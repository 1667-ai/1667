import type { StoryApi } from "../../../client/api.js";
import { createdFact, createdFactState, matchingCreatedFacts } from "../../../shared/created-fact.js";
import type {
  FactInput,
  FactPatch,
  FactStateInput,
  FactStatePatch,
  StoryFact,
  StoryPayload
} from "../../../shared/types.js";
import { runStoryMutation, type StoryMutationOutcome } from "../app/story-mutation.js";

/**
 * The fact editor's API calls, with the conflict and unknown-outcome handling
 * every writer shares (`app/story-mutation.ts`). Pure over `api`: no store, no
 * toast. A create is the one call that must never be sent twice after a lost
 * answer, so it can end `unresolved` and the editor keeps it as `pending`.
 */
export type FactSaveRequest =
  | { readonly kind: "create"; readonly storyId: string; readonly input: FactInput; readonly knownFactIds: ReadonlySet<string> }
  /** `landed` says whether a reloaded fact already holds what was sent. */
  | { readonly kind: "patch"; readonly storyId: string; readonly factId: string; readonly patch: FactPatch; readonly landed: (fact: StoryFact) => boolean }
  | {
      readonly kind: "state-patch";
      readonly storyId: string;
      readonly factId: string;
      readonly stateId: string;
      readonly body: FactStatePatch;
      readonly landed: (fact: StoryFact) => boolean;
    }
  | {
      readonly kind: "state-create";
      readonly storyId: string;
      readonly factId: string;
      readonly body: FactStateInput;
      readonly reviewedVersion?: StoryPayload["aggregateVersion"];
      readonly knownStateIds: ReadonlySet<string>;
    };

/** What a landed save left: the fact, and for a state create the new state. */
export interface FactSaveValue {
  readonly factId: string | null;
  readonly stateId: string | null;
}

export async function runFactSave(api: StoryApi, request: FactSaveRequest): Promise<StoryMutationOutcome<FactSaveValue>> {
  const { storyId } = request;
  switch (request.kind) {
    case "create":
      return await runStoryMutation<FactSaveValue>(
        api,
        storyId,
        async () => {
          const payload = await api.createFact(storyId, request.input);
          return { payload, factId: createdFact(payload, request.input, request.knownFactIds)?.id ?? null, stateId: null };
        },
        (reloaded) => {
          const matches = matchingCreatedFacts(reloaded, request.input, request.knownFactIds);
          if (matches.length > 1) return "ambiguous";
          return matches.length === 0 ? null : { factId: matches[0]!.id, stateId: null };
        }
      );
    case "patch":
      return await runStoryMutation<FactSaveValue>(
        api,
        storyId,
        async () => ({ payload: await api.patchFact(storyId, request.factId, request.patch), factId: request.factId, stateId: null }),
        (reloaded) => {
          const fact = reloaded.facts.find((candidate) => candidate.id === request.factId);
          return fact !== undefined && request.landed(fact) ? { factId: fact.id, stateId: null } : null;
        }
      );
    case "state-patch":
      return await runStoryMutation<FactSaveValue>(
        api,
        storyId,
        async () => ({
          payload: await api.patchFactState!(storyId, request.factId, request.stateId, request.body),
          factId: request.factId,
          stateId: request.stateId
        }),
        (reloaded) => {
          const fact = reloaded.facts.find((candidate) => candidate.id === request.factId);
          return fact !== undefined && request.landed(fact) ? { factId: fact.id, stateId: request.stateId } : null;
        }
      );
    case "state-create":
      return await runStoryMutation<FactSaveValue>(
        api,
        storyId,
        async () => {
          const payload = await api.createFactState!(storyId, request.factId, request.body, request.reviewedVersion);
          const made = createdFactState(payload, request.factId, request.body, request.knownStateIds);
          return { payload, factId: request.factId, stateId: made?.id ?? null };
        },
        (reloaded) => {
          const made = createdFactState(reloaded, request.factId, request.body, request.knownStateIds);
          return made === undefined ? null : { factId: request.factId, stateId: made.id };
        }
      );
  }
}
