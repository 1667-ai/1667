import { createServer, type ServerResponse } from "node:http";
import type { StoryApi } from "../client/api.js";
import { createDurableMutationId } from "../shared/durable-mutation-id.js";
import { applyBasicSettingsDraft } from "../shared/settings-basic-draft.js";
import { EMPTY_SAMPLING_V2 } from "../shared/settings-v2-types.js";

/** Use the real llama.cpp chat route with a loopback SSE provider. */
export async function setTokenRoute(
  api: StoryApi, baseUrl: string, preset: "llama-cpp" | "openai" | "koboldcpp" = "llama-cpp", stop?: string[]
) {
  const view = await api.getSettings();
  if (view.dataFormat !== 2 || !view.editable) throw new Error("Expected editable settings");
  const document = applyBasicSettingsDraft(view.document, {
    provider: "openai-compatible", baseUrl, apiKeyEnv: null, model: "test-model",
    temperature: 0, maxTokens: 128, contextWindow: 4096, systemPrompt: "Write coherent prose."
  });
  const profileId = document.routing.default;
  const profile = document.profiles[profileId]!;
  const model = document.models[profile.modelId]!;
  const connectionId = model.connectionId;
  const mutationId = createDurableMutationId();
  await api.saveSettings({
    transportOperationId: `fixture:${mutationId}`, mutationId, expectedStateGeneration: view.stateGeneration,
    document: {
      ...document,
      models: { ...document.models, [profile.modelId]: {
        ...model, capabilities: { ...model.capabilities, imageInput: "supported", imageTokenCeiling: 128 }
      } },
      profiles: { ...document.profiles, [profileId]: {
        ...profile, tokenProbabilities: 3, ...(stop && { sampling: { ...EMPTY_SAMPLING_V2, stop } })
      } },
      connections: { ...document.connections, [connectionId]: { ...document.connections[connectionId]!, preset } }
    }
  });
}

export function step(token: string, alternative: string, bytes?: number[]) {
  return {
    token, bytes, logprob: -0.5,
    top_logprobs: [{ token, logprob: -0.5 }, { token: " rare", logprob: -12 }, { token: alternative, logprob: -1 }]
  };
}

export function sendSteps(response: ServerResponse, text: string, steps: ReturnType<typeof step>[]) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const choice = { delta: { content: text }, logprobs: { content: steps }, finish_reason: null };
  response.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
  response.end("data: [DONE]\n\n");
}

export function renderTemplate(body: Record<string, unknown>): string {
  const last = (body.messages as { role: string; content: string }[]).at(-1);
  return last?.role === "assistant" && body.continue_final_message === true && body.add_generation_prompt === false
    ? "Assistant: " + last.content : "Assistant: ";
}

export async function tokenProvider(holdSecondRequest?: () => void) {
  const prompts: { role: string; content: string }[][] = [];
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || !(request.url?.endsWith("/chat/completions") || request.url === "/apply-template")) {
      return response.writeHead(404).end();
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.url === "/apply-template") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ prompt: renderTemplate(JSON.parse(body)) }));
      return;
    }
    prompts.push(JSON.parse(body).messages);
    if (prompts.length === 1) {
      sendSteps(response, "The moon rose.", [step("The", " A"), step(" moon", " sun"), step(" rose.", " fell."), step("", "")]);
    } else if (prompts.length === 2 && holdSecondRequest) {
      holdSecondRequest();
    } else {
      sendSteps(response, " set.", [step(" set.", " rose.")]);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a test port");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`, prompts,
    close: () => { server.close(); server.closeAllConnections(); }
  };
}
