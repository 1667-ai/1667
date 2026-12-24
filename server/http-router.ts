import type { IncomingMessage, ServerResponse } from "node:http";
import { createFailureEnvelope } from "../shared/failure-envelope.js";
import type { HttpAuthRecord } from "../shared/http-auth.js";
import { resolveHttpApiRoute } from "../shared/http-operation-policy.js";
import { ServiceError } from "./errors.js";
import {
  readBufferBody,
  readJsonBody,
  readTextBody,
  sendJson,
  waitForResponseSettlement
} from "./http.js";

import { MAX_IMPORT_BYTES } from "./import-model.js";
import {
  MAX_PROVIDER_PROBE_REQUEST_BYTES,
  MAX_SETTINGS_SAVE_REQUEST_BYTES
} from "../shared/settings-v5-limits.js";
import {
  decodeMarkdownHttpBody,
  MAX_MARKDOWN_HTTP_BODY_BYTES
} from "../shared/import-markdown-wire.js";
import type { StoryService } from "./story-service.js";
import type { ReasoningStreamDelta } from "./providers.js";
import { streamResponse } from "./stream-response.js";
import {
  optionalString,
  requireNumberValue,
  requireString,
  requireStringValue
} from "./validation.js";
import {
  requireAnyHttpCapability,
  requireHttpCapability
} from "./http-authorization.js";
import type { HttpOperationSessionStore } from "./http-operation-sessions.js";
import {
  applyCorsResponseHeaders,
  handleCorsPreflight
} from "./http-cors.js";
import {
  HTTP_API_PROTOCOL_VERSION,
  HTTP_FIDELITY_HEADER,
  HTTP_SERVER_INSTANCE_HEADER
} from "../shared/http-protocol.js";
import { AI_1667_BUILD_IDENTITY } from "../shared/build-identity.js";
import type {
  MutatingWorkerMethod
} from "../shared/worker-protocol.js";
import { runHttpOperationMutation } from "./http-operation-mutation.js";
import {
  handleHttpOperationControl,
  requireHttpOperationTicket,
  requireOperationSessionCapability
} from "./http-operation-control.js";
import {
  parseCanonicalApiPath,
  requireCompatibleHttpClient,
  requireCurrentHttpServerInstance
} from "./http-router-protocol.js";
import { httpRecoveryWarnings } from "./http-recovery-warnings.js";
import {
  createHttpServerProof,
  HTTP_SERVER_PROOF_HEADER,
  HTTP_SERVER_PROOF_PATH,
  isHttpServerProofNonce
} from "../shared/http-server-proof.js";
import type { InternalErrorReporter } from "./internal-error-reporter.js";
import type {
  HttpDataDirectoryIdentity
} from "./data-directory-id.js";
import { toPublicServiceError } from "./service-error-policy.js";
import { requireImageInputEntryPointsOpen, withImageStagePermit } from "./image-stage-permit.js";
import {
  isSourceImageMediaType,
  MAX_SOURCE_IMAGE_BYTES,
  type SourceImageMediaType
} from "../shared/image-attachment.js";
import { parseTakeMerge } from "./take-merge.js";
import { parseAdvisorDirections, parseTokenAlternative, parseWorkerContinueImages } from "./worker-continue-target.js";
import {
  maybeHandleAsideApi
} from "./aside-http-route.js";
import { maybeHandleFactConsistencyApi } from "./fact-consistency-http-route.js";
export interface HttpRouterContext {
  readonly authRecord: HttpAuthRecord;
  readonly dataDirectoryIdentity: HttpDataDirectoryIdentity | null;
  readonly developmentOrigin: string | null;
  readonly service: StoryService | null;
  readonly errorReporter: InternalErrorReporter;
  readonly operationSessions: HttpOperationSessionStore;
  readonly mutationGate?: HttpMutationGate;
}

export interface HttpMutationGate {
  run<T>(work: () => Promise<T>): Promise<T>;
}

export async function handleHttpRequest(
  context: HttpRouterContext,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const host = request.headers.host ?? "";
  if (host !== new URL(context.authRecord.origin).host) {
    throw new ServiceError(403, "Forbidden host");
  }
  const method = request.method ?? "GET";
  const origin = request.headers.origin;
  const sameOrigin = origin === undefined || origin === context.authRecord.origin;
  const allowedDevelopmentOrigin = origin === context.developmentOrigin;
  if (!sameOrigin && !allowedDevelopmentOrigin) {
    throw new ServiceError(403, "Forbidden origin");
  }
  applyCorsResponseHeaders(request, response, context.developmentOrigin);
  if (handleCorsPreflight(request, response, context.developmentOrigin)) return;
  const url = new URL(request.url ?? "/", context.authRecord.origin);
  if (url.pathname === "/.well-known/1667-instance" && method === "GET") {
    return sendJson(response, 200, {
      schema: 1,
      origin: context.authRecord.origin,
      instanceId: context.authRecord.instanceId
    });
  }
  if (url.pathname === HTTP_SERVER_PROOF_PATH && method === "HEAD") {
    const nonce = url.searchParams.get("nonce");
    if (nonce === null
      || url.searchParams.size !== 1
      || !isHttpServerProofNonce(nonce)
      || url.search !== `?nonce=${nonce}`) {
      throw new ServiceError(400, "Invalid server-proof challenge");
    }
    response.setHeader("cache-control", "no-store");
    response.setHeader(HTTP_SERVER_PROOF_HEADER, createHttpServerProof(
      context.authRecord,
      nonce
    ));
    response.statusCode = 204;
    response.end();
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    return await handleApi(
      context,
      request,
      response,
      url.pathname,
      url.searchParams
    );
  }
  throw new ServiceError(404, `No route: ${method} ${url.pathname}`);
}

async function handleApi(
  context: HttpRouterContext,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  searchParams: URLSearchParams
): Promise<void> {
  const method = request.method ?? "GET";
  const segments = parseCanonicalApiPath(pathname);
  const [rawHead, id, sub, subId, action, extra] = segments;
  // Only the Generation Record detail route consumes a segment past
  // `action`, as its record id. Every other route must reject one here,
  // before any branch below can match a shared prefix (e.g. "rewrite")
  // while ignoring a trailing segment that follows it.
  if (extra !== undefined
    && !(sub === "nodes" && action === "generation-records" && method === "GET")
    && !(sub === "facts" && action === "states" && (method === "PATCH" || method === "DELETE"))) {
    throw new ServiceError(404, `No route: ${method} ${pathname}`);
  }
  response.setHeader(
    HTTP_SERVER_INSTANCE_HEADER,
    context.authRecord.instanceId
  );
  if (rawHead === "health"
    && id === undefined
    && method === "GET") {
    requireCurrentHttpServerInstance(request, context.authRecord.instanceId);
    const capabilityScope = requireAnyHttpCapability(
      request,
      context.authRecord
    );
    if (context.service === null
      || context.dataDirectoryIdentity === null
      || !context.operationSessions.isAdmissionOpen()) {
      return sendJson(response, 503, { error: "1667 is still opening its data" });
    }
    return sendJson(response, 200, {
      ok: true,
      buildIdentity: AI_1667_BUILD_IDENTITY,
      ...context.dataDirectoryIdentity,
      serverInstanceId: context.authRecord.instanceId,
      recoveryWarnings: httpRecoveryWarnings(
        context.service,
        capabilityScope
      )
    });
  }
  if (rawHead === "operations") {
    requireCompatibleHttpClient(request);
    requireCurrentHttpServerInstance(request, context.authRecord.instanceId);
    return await handleHttpOperationControl(
      context,
      request,
      response,
      pathname,
      method
    );
  }
  requireCompatibleHttpClient(request);
  requireCurrentHttpServerInstance(request, context.authRecord.instanceId);
  let protectedRoute: ReturnType<typeof resolveHttpApiRoute>;
  try {
    protectedRoute = resolveHttpApiRoute(method, pathname);
  } catch {
    context.operationSessions.authenticate(
      requireOperationSessionCapability(request)
    );
    throw new ServiceError(404, `No route: ${method} ${pathname}`);
  }
  const service = context.service;
  if (service === null) {
    throw new ServiceError(
      503,
      "1667 is still opening its data",
      "resource_busy"
    );
  }
  const head = protectedRoute.head;

  const capability = requireOperationSessionCapability(request);
  const ticket = requireHttpOperationTicket(request);
  const operation = context.operationSessions.begin(
    capability,
    ticket,
    method,
    pathname
  );
  if (operation.scope !== protectedRoute.scope) {
    const error = new ServiceError(
      403,
      `The ${protectedRoute.scope} operation-session scope is required`,
      "forbidden"
    );
    operation.finish({
      state: "failed",
      failure: createFailureEnvelope(toPublicServiceError(error))
    });
    throw error;
  }

  const route = async (): Promise<void> => {
  const jsonBody = () => readJsonBody(request, operation.signal);
  const textBody = (maxBytes: number) =>
    readTextBody(request, maxBytes, operation.signal);
  const mutate = <M extends MutatingWorkerMethod>(
    workerMethod: M,
    input: unknown,
    onDelta?: (text: string) => void | Promise<void>,
    signal = operation.signal,
    onReasoning?: (delta: ReasoningStreamDelta) => void | Promise<void>,
    canCommitStoppedAside?: () => boolean
  ) => {
    if (operation.mutationId === null) {
      throw new ServiceError(
        500,
        "HTTP mutation reached service without durable identity"
      );
    }
    if (operation.expectedAggregateVersion === null) {
      throw new ServiceError(
        500,
        "HTTP story mutation reached service without an aggregate version"
      );
    }
    return runHttpOperationMutation(
      service,
      operation.mutationId,
      workerMethod,
      input,
      signal,
      ticket,
      operation.expectedAggregateVersion,
      onDelta,
      onReasoning,
      canCommitStoppedAside
    );
  };
  if (head === "stories" && id !== undefined
    && await maybeHandleAsideApi({
      storyId: id,
      sub,
      subId,
      action,
      method,
      searchParams,
      request,
      response,
      service,
      jsonBody,
      mutate,
      operation,
      errorReporter: context.errorReporter
  })) {
    return;
  }
  if (head === "stories" && id !== undefined && protectedRoute.method === "factDependencies") {
    return sendJson(response, 200, await service.factDependencies({ ...await jsonBody(), storyId: id }, operation.signal));
  }
  if (head === "stories" && id !== undefined && protectedRoute.method === "suggestFactStates") {
    const { partId, genId, expectedTextHash, expectedAggregateVersion } = await jsonBody();
    return sendJson(response, 200, await service.suggestFactStates(
      { storyId: id, partId, genId, expectedTextHash, expectedAggregateVersion }, operation.signal
    ));
  }
  if (head === "stories" && id !== undefined
    && await maybeHandleFactConsistencyApi({
      storyId: id,
      sub,
      subId,
      method,
      response,
      service,
      jsonBody,
      mutate: (input) => mutate("checkFactConsistency", input)
    })) {
    return;
  }
  if (head === "settings" && id === undefined) {
    if (method === "GET") {
      const view = await service.getSettings();
      // Older clients reject unknown settings fields.
      if (view.dataFormat === 2) {
        const { effectiveProseTokenRefusal, effectiveProseSlots, ...legacy } = view;
        return sendJson(response, 200, {
          ...legacy,
          ...(searchParams.get("tokenContinuation") === "1" && { effectiveProseTokenRefusal }),
          ...(searchParams.get("advisorSlots") === "1" && { effectiveProseSlots })
        });
      }
      return sendJson(response, 200, view);
    }
    if (method === "PUT") {
      const command = await readJsonBody(request, operation.signal, MAX_SETTINGS_SAVE_REQUEST_BYTES);
      requireCommandMutationId(command, operation.mutationId);
      return sendJson(response, 200, await service.saveSettings({
        ...command,
        transportOperationId: ticket
      }, operation.signal));
    }
  }
  if (head === "settings" && id === "pending" && method === "DELETE") {
    const command = await jsonBody();
    requireCommandMutationId(command, operation.mutationId);
    return sendJson(response, 200, await service.discardPendingSettings({
      ...command,
      transportOperationId: ticket
    }));
  }
  if (head === "settings" && id === "probe-context" && method === "POST") {
    return sendJson(
      response,
      200,
      await service.probeContextWindow(
        await readJsonBody(request, operation.signal, MAX_PROVIDER_PROBE_REQUEST_BYTES),
        operation.signal
      )
    );
  }
  if (head === "settings" && id === "check-server" && method === "POST") {
    return sendJson(
      response,
      200,
      await service.checkModelServer(
        await readJsonBody(request, operation.signal, MAX_PROVIDER_PROBE_REQUEST_BYTES),
        operation.signal
      )
    );
  }
  if (head === "settings" && id === "discover-models" && method === "POST") {
    return sendJson(
      response,
      200,
      await service.discoverModels(
        await readJsonBody(request, operation.signal, MAX_PROVIDER_PROBE_REQUEST_BYTES),
        operation.signal
      )
    );
  }
  if (head === "settings" && id === "resolve-sampling-bias" && method === "POST") {
    return sendJson(
      response,
      200,
      await service.resolveSamplingBias(
        await readJsonBody(request, operation.signal, MAX_PROVIDER_PROBE_REQUEST_BYTES),
        operation.signal
      )
    );
  }
  // No settings and no story id: this always counts against the backend's
  // own effective prose route, so the body carries only the messages.
  if (head === "settings" && id === "count-tokens" && method === "POST") {
    return sendJson(
      response,
      200,
      await service.countPromptTokens((await jsonBody()).messages, operation.signal)
    );
  }

  if (head === "stories" && id === undefined) {
    if (method === "GET") return sendJson(response, 200, await service.listStories());
    if (method === "POST") {
      const title = (optionalString((await jsonBody()).title) ?? "").trim() || "Untitled";
      return sendJson(response, 201, await mutate("createStory", { title }));
    }
  }
  // A read, but the query travels in a body: it is the writer's own prose and
  // must not land in a URL, a log line, or a proxy cache key.
  if (head === "stories" && id === "search" && method === "POST") {
    return sendJson(
      response,
      200,
      await service.searchStories(await jsonBody(), operation.signal)
    );
  }
  if (head === "stories" && id === "catalog-page" && method === "POST") {
    return sendJson(response, 200, await service.listStoriesPage(
      await jsonBody()
    ));
  }
  if (head === "stories" && id !== undefined && sub === undefined) {
    if (method === "GET") return sendJson(response, 200, await service.loadStory(id));
    if (method === "DELETE") return sendJson(response, 200, await mutate("deleteStory", { id }));
    if (method === "PATCH") {
      const title = requireString((await jsonBody()).title, "title").trim();
      return sendJson(response, 200, await mutate("renameStory", { id, title }));
    }
  }
  if (head === "stories" && id !== undefined
    && sub === "authors-note" && method === "PUT") {
    const body = await jsonBody();
    return sendJson(
      response,
      200,
      await mutate("setAuthorsNote", {
        storyId: id,
        note: requireStringValue(body.note, "note"),
        ...(body.depth === undefined ? {} : { depth: requireNumberValue(body.depth, "depth") })
      })
    );
  }

  if (head === "stories" && id !== undefined && sub === "advisors" && method === "PUT") {
    const body = await jsonBody();
    return sendJson(response, 200, await mutate("setStoryAdvisors", {
      storyId: id, descriptions: requireStringValue(body.descriptions, "descriptions")
    }));
  }
  if (head === "stories" && id !== undefined && sub === "concepts" && method === "POST") {
    const { scope, partId, reviewedVersion } = await jsonBody();
    return sendJson(response, 200, await service.storyConcepts(id, scope, partId, reviewedVersion, operation.signal));
  }
  if (head === "stories" && id !== undefined && sub === "compare-takes" && method === "POST") {
    const { pair, reviewedVersion } = await jsonBody();
    return sendJson(response, 200, await service.compareTakes(id, pair, reviewedVersion, operation.signal));
  }
  if (head === "stories" && id !== undefined && sub === "directions" && method === "POST") {
    const { parentId, reviewedVersion } = await jsonBody();
    return sendJson(response, 200, await service.suggestDirections(
      id, parentId === null ? null : requireString(parentId, "parentId"), reviewedVersion, operation.signal
    ));
  }
  if (head === "stories" && id !== undefined
    && sub === "author-brief" && method === "PUT") {
    const body = await jsonBody();
    return sendJson(
      response,
      200,
      await mutate("setAuthorBrief", {
        storyId: id,
        brief: requireStringValue(body.brief, "brief")
      })
    );
  }
  if (head === "stories" && id !== undefined
    && sub === "facts-budget" && method === "PUT") {
    const body = await jsonBody();
    return sendJson(
      response,
      200,
      await mutate("setFactsBudget", {
        storyId: id,
        budgetTokens: body.budgetTokens
      })
    );
  }
  if (head === "stories" && id !== undefined
    && sub === "phrase-bias" && method === "PUT") {
    const body = await jsonBody();
    return sendJson(
      response,
      200,
      await mutate("setPhraseBias", {
        storyId: id,
        phraseBias: body.phraseBias
      })
    );
  }
  if (head === "stories" && id !== undefined
    && sub === "banned-strings" && method === "PUT") {
    const body = await jsonBody();
    return sendJson(
      response,
      200,
      await mutate("setBannedStrings", {
        storyId: id,
        bannedStrings: body.bannedStrings
      })
    );
  }

  if (head === "import" && id === "sillytavern" && sub === undefined && method === "POST") {
    return sendJson(
      response,
      201,
      await mutate("importSillyTavern", {
        jsonl: await textBody(MAX_IMPORT_BYTES)
      })
    );
  }

  if (head === "import" && id === "novelai" && sub === undefined && method === "POST") {
    return sendJson(
      response,
      201,
      await mutate("importNovelAI", {
        storyContainerJson: await textBody(MAX_IMPORT_BYTES)
      })
    );
  }

  if (head === "import" && id === "openloom" && sub === undefined && method === "POST") {
    return sendJson(response, 201, await mutate("importOpenLoom", {
      jsonText: await readTextBody(request, MAX_IMPORT_BYTES, operation.signal, true)
    }));
  }

  if (head === "import" && id === "scenario" && sub === undefined && method === "POST") {
    return sendJson(
      response,
      201,
      await mutate("importScenario", {
        jsonText: await textBody(MAX_IMPORT_BYTES)
      })
    );
  }

  if (head === "import" && id === "markdown" && sub === undefined && method === "POST") {
    const framedBody = await textBody(MAX_MARKDOWN_HTTP_BODY_BYTES);
    let decoded: ReturnType<typeof decodeMarkdownHttpBody>;
    try {
      decoded = decodeMarkdownHttpBody(framedBody);
    } catch (error) {
      throw new ServiceError(400, error instanceof Error ? error.message : "Invalid Markdown import");
    }
    const { markdown, defaultTitle } = decoded;
    if (Buffer.byteLength(markdown) > MAX_IMPORT_BYTES) {
      throw new ServiceError(413, "Request body too large");
    }
    return sendJson(
      response,
      201,
      await mutate("importMarkdown", {
        markdown,
        ...(defaultTitle !== undefined ? { defaultTitle } : {})
      })
    );
  }

  if (head === "stories" && id !== undefined && sub === "switch" && method === "POST") {
    const body = await jsonBody();
    const nodeId = requireString(body.nodeId, "nodeId");
    const { nodeId: _discarded, ...options } = body;
    return sendJson(
      response,
      200,
      await mutate("switchLine", { storyId: id, nodeId, options })
    );
  }
  if (head === "stories" && id !== undefined && method === "POST"
    && (sub === "continue" || sub === "continue-from-token" || sub === "continue-advisors")) {
    const body = await jsonBody();
    const images = parseWorkerContinueImages(body.images);
    if ((sub === "continue-advisors" && body.alternative !== undefined)
      || (sub !== "continue-advisors" && body.advisorDirections !== undefined)) {
      throw new ServiceError(400, "Advisor directions require the continue-advisors route without a token alternative.");
    }
    const alternative = sub === "continue-from-token" ? parseTokenAlternative(body.alternative) : undefined;
    return await streamResponse(request, response,
      (onDelta, signal, onReasoning) => mutate("continueStory", {
        storyId: id,
        instruction: requireStringValue(body.instruction, "instruction"),
        genId: requireString(body.genId, "genId"),
        target: {
          ...(alternative === undefined ? {} : { alternative }),
          ...(body.merge === undefined ? {} : { merge: parseTakeMerge(body.merge) }),
          ...(sub === "continue-advisors" && { advisorDirections: parseAdvisorDirections(body.advisorDirections) }),
          ...(body.parentId === undefined ? {} : {
            parentId: body.parentId as string | null
          }),
          ...(body.appendTo === undefined ? {} : {
            appendTo: requireString(body.appendTo, "appendTo")
          }),
          ...(body.expectedTextHash === undefined ? {} : {
            expectedTextHash: requireString(
              body.expectedTextHash,
              "expectedTextHash"
            )
          })
        },
        // D6: images ride beside instruction/genId, never inside target.
        // This route builds `target` explicitly above, so images need their
        // own field here or the HTTP path would silently drop them.
        ...(images.length === 0 ? {} : { images })
      }, onDelta, signal, onReasoning),
      (result) => ({ type: "done", story: result.payload, droppedFacts: result.droppedFacts }),
      operation.signal,
      context.errorReporter,
      "continueStory",
      (failure) => operation.finish({ state: "failed", failure }));
  }
  if (head === "stories" && id !== undefined && sub === "summary-take" && method === "POST") {
    const body = await jsonBody();
    return await streamResponse(request, response,
      (onDelta, signal, onReasoning) => mutate(
        "createSummaryTake",
        {
          storyId: id,
          body
        },
        onDelta,
        signal,
        onReasoning
      ),
      (result) => ({ type: "done", nodeId: result.nodeId, narrowedTo: result.narrowedTo }),
      operation.signal,
      context.errorReporter,
      "createSummaryTake",
      (failure) => operation.finish({ state: "failed", failure }));
  }
  if (head === "stories" && id !== undefined && sub === "chapter-breaks") {
    if (subId === undefined && method === "POST") {
      const body = await jsonBody();
      const title = body.title === undefined ? "" : requireStringValue(body.title, "title");
      return sendJson(response, 201, await mutate("createChapterBreak", {
        storyId: id,
        parentPartId: requireString(body.parentPartId, "parentPartId"),
        title
      }));
    }
    if (subId !== undefined && action === undefined && method === "PATCH") {
      const title = requireStringValue((await jsonBody()).title, "title");
      return sendJson(response, 200, await mutate("renameChapterBreak", {
        storyId: id,
        breakId: subId,
        title
      }));
    }
    if (subId === undefined && action === undefined && method === "PATCH") {
      const title = requireStringValue((await jsonBody()).title, "title");
      return sendJson(response, 200, await mutate("renameChapterBreak", {
        storyId: id,
        breakId: null,
        title
      }));
    }
    if (subId !== undefined && action === undefined && method === "DELETE") {
      const removedFingerprint = requireString(
        (await jsonBody()).removedFingerprint,
        "removedFingerprint"
      );
      return sendJson(response, 200, await mutate("removeChapterBreak", {
        storyId: id,
        breakId: subId,
        removedFingerprint
      }));
    }
    if (subId !== undefined && action === "move" && method === "POST") {
      const parentPartId = requireString((await jsonBody()).parentPartId, "parentPartId");
      return sendJson(response, 200, await mutate("moveChapterBreak", {
        storyId: id,
        breakId: subId,
        parentPartId
      }));
    }
    if (subId !== undefined && action === "restore" && method === "POST") {
      const removed = await jsonBody();
      return sendJson(response, 200, await mutate("restoreChapterBreak", {
        storyId: id,
        breakId: subId,
        removed
      }));
    }
    if (subId !== undefined && action === "summarize" && method === "POST") {
      await jsonBody();
      return sendJson(
        response,
        200,
        await mutate("summarizeChapter", {
          storyId: id,
          breakId: subId
        })
      );
    }
    if (subId !== undefined && action === "preview" && method === "GET") {
      return sendJson(
        response,
        200,
        await service.previewChapterBreakRemoval(id, subId)
      );
    }
  }
  if (head === "stories" && id !== undefined
    && sub === "unknown-outcomes" && subId !== undefined) {
    if (action === undefined && method === "GET") {
      return sendJson(
        response,
        200,
        await service.getUnknownOutcomeStatus(id, subId)
      );
    }
    if (action === "ack" && method === "POST") {
      await jsonBody();
      return sendJson(
        response,
        200,
        await mutate("acknowledgeUnknownOutcomes", {
          storyId: id,
          originalProviderMutationId: subId
        })
      );
    }
  }
  if (head === "stories" && id !== undefined && sub === "nodes" && subId !== undefined && action === "take-from-cut" && method === "POST") {
    return sendJson(response, 201, await mutate("takeFromCut", {
      storyId: id,
      nodeId: subId,
      body: await jsonBody()
    }));
  }
  if (head === "stories" && id !== undefined && sub === "nodes" && subId !== undefined && action === "paste-line" && method === "POST") {
    return sendJson(response, 201, await mutate("pasteStoryLine", {
      storyId: id,
      nodeId: subId,
      body: await jsonBody()
    }));
  }
  if (head === "stories" && id !== undefined && sub === "nodes" && subId !== undefined && action === "rewrite" && method === "POST") {
    const body = await jsonBody();
    return await streamResponse(request, response,
      (onDelta, signal, onReasoning) => mutate(
        "rewriteNode",
        {
          storyId: id,
          nodeId: subId,
          body
        },
        onDelta,
        signal,
        onReasoning
      ),
      (nodeId) => ({ type: "done", nodeId }),
      operation.signal,
      context.errorReporter,
      "rewriteNode",
      (failure) => operation.finish({ state: "failed", failure }));
  }
  if (head === "stories" && id !== undefined && sub === "nodes" && subId !== undefined && action === "rewrite-partial" && method === "POST") {
    const body = await jsonBody() as Record<string, unknown>;
    const committed = await mutate("commitPartialRewrite", {
      storyId: id,
      nodeId: subId,
      streamedDigest: body.streamedDigest,
      attemptId: body.attemptId
    });
    return sendJson(response, committed === null ? 200 : 201, {
      committed
    });
  }
  if (head === "stories" && id !== undefined && sub === "nodes" && subId === undefined && method === "POST") {
    return sendJson(response, 201, await mutate("createNode", {
      storyId: id,
      body: await jsonBody()
    }));
  }
  if (head === "stories" && id !== undefined && sub === "nodes" && subId !== undefined
    && action === "token-probabilities" && method === "GET") {
    return sendJson(
      response,
      200,
      await service.getTokenProbabilities(id, subId)
    );
  }
  if (head === "stories" && id !== undefined && sub === "nodes" && subId !== undefined
    && action === "generation-records" && method === "GET") {
    if (extra === undefined) {
      return sendJson(response, 200, await service.getGenerationRecords(id, subId, operation.signal));
    }
    return sendJson(response, 200, await service.getGenerationRecord(id, subId, extra, operation.signal));
  }
  if (head === "stories" && id !== undefined && sub === "nodes" && subId !== undefined
    && action === "reasoning" && method === "GET") {
    return sendJson(
      response,
      200,
      await service.getReasoning(id, subId)
    );
  }
  if (head === "stories" && id !== undefined && sub === "nodes" && subId !== undefined
    && action === "line" && method === "GET") {
    return sendJson(
      response,
      200,
      await service.getTakeLine(id, subId)
    );
  }
  if (head === "stories" && id !== undefined && sub === "prune-unused-takes" && method === "POST") {
    return sendJson(response, 200, await mutate("pruneUnusedTakes", {
      storyId: id,
      body: await jsonBody()
    }));
  }
  if (head === "stories" && id !== undefined && sub === "nodes" && subId !== undefined && action === undefined) {
    if (method === "PATCH") {
      return sendJson(response, 200, await mutate("editNode", {
        storyId: id,
        nodeId: subId,
        body: await jsonBody()
      }));
    }
    if (method === "DELETE") {
      const expectedSubtreeCount = (await jsonBody()).expectedSubtreeCount;
      if (typeof expectedSubtreeCount !== "number") {
        throw new ServiceError(400, "expectedSubtreeCount must be an integer");
      }
      return sendJson(response, 200, await mutate("deleteNode", {
        storyId: id,
        nodeId: subId,
        expectedSubtreeCount
      }));
    }
  }
  if (head === "stories" && id !== undefined && sub === "tags"
    && subId !== undefined && action === undefined) {
    if (method === "PUT") {
      const body = await jsonBody();
      return sendJson(response, 200, await mutate("putBookmark", {
        storyId: id,
        nodeId: subId,
        name: requireString(body.name, "name"),
        // Request body says `status`; the durable mutation input keeps `label`.
        label: requireStringValue(
          body.status,
          "status"
        )
      }));
    }
    if (method === "DELETE") {
      return sendJson(response, 200, await mutate("deleteBookmark", {
        storyId: id,
        nodeId: subId
      }));
    }
  }
  if (head === "stories" && id !== undefined && sub === "facts" && action === undefined) {
    if (subId === undefined && method === "POST") {
      return sendJson(response, 201, await mutate("createFact", {
        storyId: id,
        body: await jsonBody()
      }));
    }
    if (subId !== undefined && method === "PATCH") {
      return sendJson(response, 200, await mutate("patchFact", {
        storyId: id,
        factId: subId,
        body: await jsonBody()
      }));
    }
    if (subId !== undefined && method === "DELETE") {
      return sendJson(response, 200, await mutate("deleteFact", {
        storyId: id,
        factId: subId
      }));
    }
  }
  if (head === "stories" && id !== undefined && sub === "facts"
    && subId !== undefined && action === "reorder" && method === "POST") {
    return sendJson(response, 200, await mutate("reorderFact", {
      storyId: id,
      factId: subId,
      body: await jsonBody()
    }));
  }
  if (head === "stories" && id !== undefined && sub === "facts"
    && subId !== undefined && action === "states") {
    if (extra === undefined && method === "POST") {
      return sendJson(response, 201, await mutate("createFactState", {
        storyId: id,
        factId: subId,
        body: await jsonBody()
      }));
    }
    if (extra !== undefined && method === "PATCH") {
      return sendJson(response, 200, await mutate("patchFactState", {
        storyId: id,
        factId: subId,
        stateId: extra,
        body: await jsonBody()
      }));
    }
    if (extra !== undefined && method === "DELETE") {
      return sendJson(response, 200, await mutate("deleteFactState", {
        storyId: id,
        factId: subId,
        stateId: extra
      }));
    }
  }
  if (head === "stories" && id !== undefined && sub === "import-lorebook" && method === "POST") {
    const rawBuffer = await readBufferBody(request, MAX_IMPORT_BYTES, operation.signal);
    return sendJson(
      response,
      200,
      await mutate("importLorebook", {
        storyId: id,
        archiveBytes: rawBuffer
      })
    );
  }
  if (head === "stories" && id !== undefined && sub === "import-card" && method === "POST") {
    const rawBuffer = await readBufferBody(request, MAX_IMPORT_BYTES, operation.signal);
    return sendJson(
      response,
      200,
      await mutate("importCard", {
        storyId: id,
        cardBytes: rawBuffer
      })
    );
  }

  if (head === "stories" && id !== undefined && sub === "images" && subId === undefined && method === "POST") {
    requireImageInputEntryPointsOpen();
    const mediaType = requireImageContentType(request);
    return await withImageStagePermit(operation.signal, async () => {
      const bytes = await readBufferBody(request, MAX_SOURCE_IMAGE_BYTES, operation.signal);
      return sendJson(response, 201, await service.stageStoryImage(id, mediaType, bytes));
    });
  }
  if (head === "stories" && id !== undefined && sub === "images" && subId !== undefined
    && action === undefined && method === "DELETE") {
    requireImageInputEntryPointsOpen();
    await withImageStagePermit(operation.signal, () => service.releaseStoryImage(id, subId));
    response.writeHead(204);
    return void response.end();
  }
  if (head === "stories" && id !== undefined && sub === "autoname" && method === "POST") {
    const expectedTitle = requireStringValue(
      (await jsonBody()).expectedTitle,
      "expectedTitle"
    );
    return sendJson(
      response,
      200,
      await mutate("autonameStory", {
        id,
        expectedTitle
      })
    );
  }
  if (head === "stories" && id !== undefined && sub === "export" && method === "GET") {
    // Older clients reserve /export as exportMarkdown and save it as .md.
    if (subId === "openloom") {
      const exported = await service.exportStory(id);
      response.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="${exported.filename}"`,
        [HTTP_FIDELITY_HEADER]: encodeURIComponent(JSON.stringify(exported.fidelity))
      });
      return void response.end(exported.jsonText);
    }
    const exported = await service.exportMarkdownWithReport(id);
    response.writeHead(200, {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": `attachment; filename="${exported.filename}"`,
      // Markdown cannot carry Side Notes. Keep the exact fidelity report on
      // the transport so HTTP callers can show the loss to the user.
      [HTTP_FIDELITY_HEADER]: encodeURIComponent(JSON.stringify(exported.fidelity))
    });
    return void response.end(exported.markdown);
  }
  throw new ServiceError(404, `No route: ${method} ${pathname}`);
  };
  const mutation = operation.mutationId !== null;
  try {
    if (mutation && context.mutationGate !== undefined) {
      await context.mutationGate.run(route);
    } else {
      await route();
    }
    const settlement = await waitForResponseSettlement(response);
    operation.finish({
      state: settlement === "finished" ? "completed" : "canceled"
    });
  } catch (error) {
    if (operation.signal.aborted && isOperationCancellation(
      error,
      operation.signal
    )) {
      operation.finish({ state: "canceled" });
    } else {
      operation.finish({
        state: "failed",
        failure: createFailureEnvelope(toPublicServiceError(error))
      });
    }
    throw error;
  }
}

/**
 * Read `Content-Type` and require it to name exactly one supported Source
 * Image media type. Rejects an absent or malformed header, a multipart
 * body (its content type never matches one of the three allowed values),
 * and any `Content-Encoding` (a compressed body is bytes this route never
 * decodes, so accepting one would silently store the wrong bytes).
 */
function requireImageContentType(request: IncomingMessage): SourceImageMediaType {
  if (request.headers["content-encoding"] !== undefined) {
    throw new ServiceError(
      415,
      "Image uploads do not accept a Content-Encoding.",
      "image_type_not_supported"
    );
  }
  const raw = request.headers["content-type"];
  const header = Array.isArray(raw) ? raw[0] : raw;
  const mediaType = header?.split(";")[0]?.trim().toLowerCase();
  if (!isSourceImageMediaType(mediaType)) {
    throw new ServiceError(
      415,
      "Image uploads must declare Content-Type image/png, image/jpeg, or image/webp.",
      "image_type_not_supported"
    );
  }
  return mediaType;
}

function isOperationCancellation(
  error: unknown,
  signal: AbortSignal
): boolean {
  return error === signal.reason
    || (error instanceof Error && error.name === "AbortError");
}

function requireCommandMutationId(
  command: Readonly<Record<string, unknown>>,
  reservedMutationId: string | null
): void {
  if (reservedMutationId === null
    || command.mutationId !== reservedMutationId) {
    throw new ServiceError(
      409,
      "Settings command mutation ID does not match its reservation",
      "invalid_request"
    );
  }
}
