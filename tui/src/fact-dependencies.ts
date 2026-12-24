import { apiErrorCode } from "../../client/api-error.js";
import { dependencyRewrite, dependencyRows } from "../../client/fact-dependencies.js";
import { dependencyRequest, type FactChange, type FactDependencyReport } from "../../shared/fact-dependencies.js";
import type { ActionContext } from "./action-context.js";
import type { AppSource } from "./app.js";
import { openRetakeComposer } from "./composer-ownership.js";
import { blockFactConsistencyCheck } from "./fact-consistency-guard.js";
import type { ResolvedKey } from "./keys.js";
import { submitRewriteComposer } from "./rewrite-action.js";
import type { RuntimeState } from "./state.js";
import { generationBusy, landOnNode } from "./story-actions.js";
import { adoptSameStoryPayload } from "./story-adoption.js";

export interface DependencyReview {
  change: FactChange;
  cursor: number;
  plan?: FactDependencyReport;
  report?: FactDependencyReport;
  replanning?: boolean;
  pending?: AbortController;
  error?: string;
}

async function request(
  state: RuntimeState, source: AppSource, context: ActionContext, review: DependencyReview, planToken?: string
) {
  if (!source.api.factDependencies || review.pending || blockFactConsistencyCheck(state)) return;
  const controller = new AbortController();
  review.pending = controller;
  delete review.error;
  context.repaint();
  try {
    const result = await source.api.factDependencies(
      dependencyRequest(review.change, state.payload, planToken), controller.signal
    );
    if (controller.signal.aborted || state.factDependencies !== review) return;
    if (planToken) {
      review.report = result;
      review.cursor = 0;
      delete review.replanning;
    } else review.plan = result;
  } catch (error) {
    if (!controller.signal.aborted) {
      delete review.plan;
      if (apiErrorCode(error) === "revision_conflict") {
        const fresh = await source.api.loadStory(review.change.storyId).catch(() => null);
        if (!fresh || controller.signal.aborted || state.factDependencies !== review || state.payload.id !== fresh.id) {
          if (!controller.signal.aborted) review.error = "Could not reload the story. Try again.";
          return;
        }
        adoptSameStoryPayload(state, fresh, context.cache);
        if (state.factDependencies !== review) {
          state.mode = "NAV";
          state.toast = "The Fact changed. Find dependent parts again.";
          return;
        }
      }
      review.error = error instanceof Error ? error.message : "Could not check the Fact.";
    }
  } finally {
    if (review.pending === controller) delete review.pending;
    context.repaint();
  }
}

export async function openDependencies(state: RuntimeState, source: AppSource, context: ActionContext) {
  const review = state.factDependencies;
  if (!review || review.change.storyId !== state.payload.id || !source.api.factDependencies) {
    state.toast = "Connect to a 1667 server and change a Fact State first";
    return;
  }
  state.mode = "FACT-DEPENDENCIES";
  if (!review.report && !review.pending) {
    delete review.plan;
    await request(state, source, context, review);
  }
}

export async function dependencyAction(
  { action }: ResolvedKey, state: RuntimeState, source: AppSource, context: ActionContext
) {
  const review = state.factDependencies;
  if (action === "cancel" || !review || review.change.storyId !== state.payload.id) {
    review?.pending?.abort();
    delete review?.pending;
    if (review?.replanning && review.change.storyId === state.payload.id) {
      delete review.replanning;
      delete review.error;
      delete review.plan;
    } else state.mode = "NAV";
    return;
  }
  if (review.pending) return;
  const { plan, change } = review;
  const report = review.replanning ? undefined : review.report;
  if (report && action === "new-item") {
    review.replanning = true;
    delete review.plan;
    await request(state, source, context, review);
    return;
  }
  if (!report) {
    if (action === "apply" && plan?.requestCount) {
      await request(state, source, context, review, plan.planToken);
    } else if (action === "open-selected" && !plan) {
      await request(state, source, context, review);
    }
    return;
  }
  if (action === "focus-next" || action === "focus-previous") {
    review.cursor = Math.max(0, Math.min(report.findings.length - 1, review.cursor + (action === "focus-next" ? 1 : -1)));
    return;
  }
  if (action !== "open-selected" && action !== "send-as-take") return;
  const payload = state.payload;
  const row = dependencyRows({ change, report }, payload)[review.cursor];
  if (!row || generationBusy(state) || blockFactConsistencyCheck(state)) return;
  if (row.status === "stale") {
    state.toast = "This finding is out of date";
    return;
  }
  const { partId } = row.part;
  if (row.status === "off-line") {
    if (action !== "open-selected") return;
    await context.backend.run("opening story line", async task => {
      const updated = await source.api.switchLine(task.storyId, partId);
      if (!task.storyCurrent()) return;
      adoptSameStoryPayload(state, updated, context.cache);
      if (task.interactionCurrent() && state.mode === "FACT-DEPENDENCIES") {
        landOnNode(state, source, partId);
        state.mode = "FACT-DEPENDENCIES";
      }
    });
    return;
  }
  if (action === "open-selected") {
    landOnNode(state, source, partId);
    state.mode = "FACT-DEPENDENCIES";
    return;
  }
  const target = await dependencyRewrite(change, row.part, payload);
  if (state.factDependencies !== review || state.mode !== "FACT-DEPENDENCIES" || state.payload !== payload
    || report.findings[review.cursor] !== row.part || state.backendTask || generationBusy(state)) return;
  if (!target) {
    state.toast = "This finding is out of date";
    return;
  }
  landOnNode(state, source, partId);
  const intent = {
    kind: "rewrite" as const, start: target.start, end: target.end, expected: target.expected,
    dependency: { change, instruction: target.instruction }
  };
  const prompt = openRetakeComposer(state, partId, target.instruction, intent);
  await submitRewriteComposer(state, source, context, prompt, intent, target.instruction, target.destination);
}
