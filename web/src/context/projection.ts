import { nextRequestEstimate, type NextRequestContext } from "../../../shared/request-projection.js";
import { estimateResponseGrowthTokens } from "../../../shared/response-growth-estimate.js";
import type { StoryPayload } from "../../../shared/types.js";
import type { StoryComposeDraft } from "../compose/state.js";
import { promptFingerprint } from "./fingerprint.js";
import type { ContextRuntime, ProjectionSnapshot } from "./state.js";

/** What the projection is built from. Two equal inputs give the same request. */
export interface ProjectionInputs {
  readonly storyId: string;
  readonly payload: StoryPayload;
  readonly targetId: string | null;
  readonly retakeId: string | null;
  readonly instruction: string;
  readonly images: StoryComposeDraft["images"];
  readonly runtime: ContextRuntime;
}

/** The next request as Continue (or a retake) would send it: the same
 * `continuationIntent` the send uses, and the same estimate the TUI meter reads. */
export function projectNextRequest(inputs: ProjectionInputs): ProjectionSnapshot {
  const { runtime } = inputs.runtime;
  const base = {
    systemPrompt: runtime.systemPrompt,
    defaultContinueDirection: runtime.activeWriting.defaultContinueDirection,
    instruction: inputs.instruction,
    assistantPrefill: runtime.assistantPrefill,
    continuationPromptLayout: runtime.continuationPromptLayout,
    contextWindow: runtime.contextWindow,
    maxTokens: runtime.maxTokens,
    remoteModelId: runtime.model,
    draftImages: inputs.images.map((image) => image.attachment),
    imageTokenStrategy: runtime.imageTokenStrategy
  };
  const lastId = inputs.payload.path.at(-1)?.id ?? null;
  const context: NextRequestContext = inputs.retakeId !== null
    ? { ...base, operation: "retake", targetId: inputs.retakeId }
    : { ...base, operation: "continue", targetId: inputs.targetId ?? lastId };
  const estimate = nextRequestEstimate(inputs.payload, context);
  return {
    storyId: inputs.storyId,
    estimate,
    operation: context.operation,
    model: runtime.model,
    growthTokens: estimateResponseGrowthTokens({
      payload: inputs.payload,
      maxOutputTokens: runtime.maxTokens,
      requestTokens: estimate.tokens,
      contextWindow: runtime.contextWindow
    }),
    contextWindow: runtime.contextWindow,
    maxOutputTokens: runtime.maxTokens,
    fingerprint: promptFingerprint(estimate.messages, inputs.runtime.route)
  };
}
