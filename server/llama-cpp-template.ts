import type { ChatMessage } from "../shared/prompt-plan.js";
import type { GenerationSettings } from "../shared/types.js";
import { ProviderError } from "./errors.js";
import { postProviderJson } from "./provider-json.js";
import { providerRoot } from "./provider-url.js";

/** Build one llama.cpp template request with explicit continuation semantics. */
export function llamaCppTemplateRequest(
  model: string,
  messages: readonly ChatMessage[]
): Record<string, unknown> {
  const route = model.length === 0 ? {} : { model };
  const continuesAssistant = messages.at(-1)?.role === "assistant";
  return {
    ...route,
    messages,
    add_generation_prompt: !continuesAssistant,
    ...(continuesAssistant ? { continue_final_message: true } : {})
  };
}

export function requireOpenPrefill(prompt: unknown, prefix: string): void {
  if (typeof prompt !== "string" || !prompt.endsWith(prefix)) {
    throw new ProviderError("The llama.cpp template does not keep the assistant prefill open.");
  }
}

/** Some llama.cpp templates close or remove the last message even with
 * explicit continuation flags. Check a short sample without sending the
 * story or its images a second time. Preserve any trailing whitespace. */
export async function checkLlamaCppTemplatePrefill(
  settings: GenerationSettings, prefix: string, signal: AbortSignal
): Promise<void> {
  const sample = "The lamp flick" + prefix.slice(prefix.trimEnd().length);
  const result = await postProviderJson(settings, `${providerRoot(settings)}/apply-template`,
    llamaCppTemplateRequest(settings.model, [
      { role: "user", content: "Write a line." },
      { role: "assistant", content: sample }
    ]), {}, { signal });
  requireOpenPrefill(result && typeof result === "object" && "prompt" in result && result.prompt, sample);
}
