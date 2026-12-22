import type { GenerationSettings } from "../shared/types.js";
import { GenerationResultError, GenerationStoppedError, ServiceError, timeoutProvenanceOf } from "./errors.js";
import { providerRuntimeFor } from "./provider-runtime.js";
import type { ContinueStoryEffect } from "./story-provider-effect.js";
import { prepareProviderStoryEffect } from "./story-provider-preparation.js";

type ProviderStart = () => void | Promise<void>;

export interface PreparedContinuation {
  settings: GenerationSettings;
  llamaSlots?: number;
  intent: unknown;
  generate: (signal: AbortSignal, start: ProviderStart) => Promise<ContinueStoryEffect | null>;
  rememberStoppedGenerationHandoff: () => void;
}

/** All prompts passed admission on the same line. Only the last one streams
 * to the writer. Each response owns its own Generation Record. */
export async function generateAdvisorContinuations(
  requests: readonly PreparedContinuation[],
  signal: AbortSignal,
  providerStarted: ProviderStart
): Promise<ContinueStoryEffect | null> {
  const { settings, llamaSlots } = requests[0]!;
  if (providerRuntimeFor(settings).preset !== "llama-cpp") {
    throw new ServiceError(409, "The prose provider changed. Reconnect before you retry.");
  }
  const width = Math.min(requests.length, llamaSlots ?? 1);
  let started: Promise<void> | undefined;
  const start = () => started ??= Promise.resolve().then(providerStarted);
  const controller = new AbortController();
  const groupSignal = AbortSignal.any([signal, controller.signal]);
  const effects: ContinueStoryEffect[] = [];
  for (let offset = 0; offset < requests.length; offset += width) {
    if (signal.aborted) return null;
    const wave = requests.slice(offset, offset + width).map(async (request) => {
      try {
        return await request.generate(groupSignal, start);
      } catch (error) {
        // Only a timeout on the visible stream can offer a partial save.
        if (request !== requests.at(-1) && timeoutProvenanceOf(error) !== null) {
          throw new GenerationResultError(502, "An advisor request timed out. No takes from this group were saved.");
        }
        throw error;
      }
    });
    try {
      for (const effect of await Promise.all(wave)) {
        if (!effect) return null;
        effects.push(effect);
      }
    } catch (error) {
      controller.abort();
      await Promise.allSettled(wave);
      throw error;
    }
  }
  const visible = effects.pop()!;
  try {
    return { ...visible, advisorSiblings: effects.map((effect) => prepareProviderStoryEffect(effect)) };
  } catch (error) {
    if (error instanceof GenerationStoppedError) requests.at(-1)!.rememberStoppedGenerationHandoff();
    throw error;
  }
}
