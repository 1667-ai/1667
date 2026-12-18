import { describe, expect, test } from "bun:test";
import { initialState } from "../src/app.js";
import { setComposerText } from "../src/composer-model.js";
import { openRetakeComposer, suspendRetakeComposer } from "../src/composer-ownership.js";
import { createDemoController, demoAppSource } from "../src/demo.js";
import { createStoryViewModel, lastPartRowIndex, rowIndexForNode } from "../src/model.js";
import { nextRequestContext, projectNextRequest } from "../src/request-context.js";
import { openRewriteComposer } from "../src/rewrite-action.js";
import { nextRequestEstimate } from "../../shared/request-projection.js";
import { formatTokensEstimate, formatTokensScaled } from "../src/rail.js";
import { estimateResponseGrowthTokens } from "../../shared/response-growth-estimate.js";
import { renderStoryScreen } from "../src/screens/story.js";
import { frameText } from "../src/screens/story/frame.js";
import type { RuntimeState, StreamView } from "../src/state.js";
import { renderPromptPlan } from "../../shared/prompt-plan.js";
import { estimateTokens } from "../../shared/tokens.js";
import { assertPromptReadyStoryPayload, type StoryPayload } from "../../shared/types.js";

const STREAM_STARTED_AT = "2026-07-22T00:00:00.000Z";

function stateWith(payload: StoryPayload): RuntimeState {
  const state = initialState(demoAppSource(), true);
  state.payload = payload;
  state.focusIndex = lastPartRowIndex(createStoryViewModel(payload));
  return state;
}

function landedEstimate(state: RuntimeState, payload: StoryPayload) {
  const landed = {
    ...state,
    payload,
    stream: null,
    focusIndex: lastPartRowIndex(createStoryViewModel(payload))
  };
  const request = projectNextRequest(landed);
  return nextRequestEstimate(request.payload, request.context);
}

function expectEstimateTotals(
  actual: ReturnType<typeof nextRequestEstimate>,
  expected: ReturnType<typeof nextRequestEstimate>
): void {
  expect(actual.tokens).toBe(expected.tokens);
  expect(actual.breakdown).toEqual(expected.breakdown);
  expect(actual.chapters).toEqual(expected.chapters);
}

function expectRenderedEstimate(state: RuntimeState, tokens: number): void {
  const text = frameText(renderStoryScreen(state, { width: 140, height: 36 }).lines);
  const value = `next request  ${formatTokensEstimate(tokens)}`;
  if (state.stream === null) {
    const growth = estimateResponseGrowthTokens({
      payload: state.payload,
      maxOutputTokens: state.maxTokens,
      requestTokens: tokens,
      contextWindow: state.contextWindow
    });
    // Request line always carries likely growth; the output cap is secondary and
    // may sit on the free readout when the request line is full.
    expect(text).toContain(`${value} +~${formatTokensScaled(growth)}`);
    expect(text).toContain(`≤${formatTokensScaled(state.maxTokens)}`);
  } else {
    expect(text).toContain(`${value} /`);
    expect(text).not.toContain("+~");
  }
}

describe("stream-aware next-request projection", () => {
  test("append deltas measure exactly like the manually landed payload", () => {
    const controller = createDemoController();
    const payload = controller.payload();
    const state = stateWith(payload);
    const leaf = payload.path.at(-1)!;
    const delta = " while rain worried the shutters".repeat(160);
    state.stream = {
      targetId: leaf.id,
      parentId: leaf.parentId,
      append: true,
      startedAt: STREAM_STARTED_AT,
      instruction: "",
      text: delta,
      genId: "append-projection"
    };

    const visibleView = createStoryViewModel(payload, state.stream);
    const projected = projectNextRequest(state, visibleView);
    assertPromptReadyStoryPayload(projected.payload);
    expect(projected.payload).toBe(visibleView.visiblePayload);
    expect(projected.payload.path.at(-1)?.text).toBe(`${leaf.text}${delta}`);
    const actual = nextRequestEstimate(projected.payload, projected.context);
    const expected = landedEstimate(state, controller.appendGenerated("", delta, true));
    const stale = nextRequestEstimate(
      payload,
      nextRequestContext(state, createStoryViewModel(payload, state.stream))
    );

    expectEstimateTotals(actual, expected);
    expect(formatTokensEstimate(actual.tokens)).not.toBe(formatTokensEstimate(stale.tokens));
    expectRenderedEstimate(state, actual.tokens);
  });

  test("direct and retake streams truncate the path and measure like landed takes", () => {
    const cases = [
      { kind: "direct", parentId: "p7", partNumber: 8, instruction: "Turn toward the flooded road." },
      { kind: "retake", parentId: "p11", partNumber: 12, instruction: "Make the compass choose again." }
    ] as const;

    for (const item of cases) {
      const controller = createDemoController();
      const payload = controller.payload();
      const state = stateWith(payload);
      const stream: StreamView = {
        targetId: `stream-${item.kind}`,
        parentId: item.parentId,
        append: false,
        startedAt: STREAM_STARTED_AT,
        instruction: item.instruction,
        text: `  \n${`The ${item.kind} line gathered weight. `.repeat(180)}\n  `,
        partNumber: item.partNumber,
        genId: `${item.kind}-projection`
      };
      state.stream = stream;
      state.focusIndex = rowIndexForNode(createStoryViewModel(payload, stream), stream.targetId);
      expect(state.focusIndex >= 0).toBeTrue();

      const projected = projectNextRequest(state);
      assertPromptReadyStoryPayload(projected.payload);
      expect(projected.payload.path).toHaveLength(item.partNumber);
      expect(projected.payload.path.at(-1)).toMatchObject({
        id: stream.targetId,
        parentId: item.parentId,
        instruction: item.instruction,
        text: stream.text.trim()
      });
      expect(projected.payload.path.some((node) => node.id === `p${item.partNumber}`)).toBeFalse();
      const actual = nextRequestEstimate(projected.payload, projected.context);
      const landed = controller.createChild(item.parentId, item.instruction, stream.text.trim());
      const expected = landedEstimate(state, landed);
      const stale = nextRequestEstimate(
        payload,
        nextRequestContext(state, createStoryViewModel(payload, stream))
      );

      expectEstimateTotals(actual, expected);
      expect(formatTokensEstimate(actual.tokens)).not.toBe(formatTokensEstimate(stale.tokens));
      expectRenderedEstimate(state, actual.tokens);
    }
  });

  test("prompted retakes project their session target for nonempty and empty drafts", () => {
    for (const instruction of ["Make the lantern answer Maren.", ""]) {
      const payload = createDemoController().payload();
      const state = stateWith(payload);
      const target = payload.path.at(-1)!;
      const prompt = openRetakeComposer(state, target.id, instruction, { kind: "retake" });
      state.focusIndex = rowIndexForNode(createStoryViewModel(payload), "p5");

      const projected = projectNextRequest(state);
      const estimate = nextRequestEstimate(projected.payload, projected.context);
      const directEstimate = nextRequestEstimate(projected.payload, {
        ...projected.context,
        operation: "continue",
        targetId: "p5"
      });

      expect(projected.context).toMatchObject({
        instruction,
        operation: "retake",
        targetId: prompt.nodeId
      });
      expect(estimate.tokens).not.toBe(directEstimate.tokens);
      expectRenderedEstimate(state, estimate.tokens);

      suspendRetakeComposer(state, prompt);
      state.mode = "NAV";
      state.stream = {
        targetId: "pending-retake",
        parentId: target.parentId,
        append: false,
        startedAt: STREAM_STARTED_AT,
        instruction,
        text: "",
        retakeNodeId: target.id
      };
      expect(projectNextRequest(state).context.operation).toBe("continue");
    }
  });

  test("a rewrite composer projects the baseline continue request, never a retake", () => {
    // PromptIntent exists precisely so `retakePrompt` can hold either
    // operation; the projection used to infer "retake" from its mere
    // presence, which was sound only while it could hold nothing else.
    const payload = createDemoController().payload();
    const state = stateWith(payload);
    const target = payload.path.at(-1)!;
    const start = 0;
    const end = Math.min(5, target.text.length);
    openRewriteComposer(state, { node: target, start, end, expected: target.text.slice(start, end) });
    setComposerText(state.composer, "an instruction that must never leak into this projection");

    const projected = projectNextRequest(state);
    expect(projected.context.operation).toBe("continue");
    expect(projected.context.instruction).toBe("");
    expect(projected.context.targetId).toBe(target.id);

    // Exactly the baseline the story would show at this row with no composer
    // open at all — a rewrite composer projects no rewrite-specific request,
    // and does not leak its typed instruction into a continuation either.
    const navProjected = projectNextRequest(stateWith(payload));
    expect(nextRequestEstimate(projected.payload, projected.context)).toEqual(
      nextRequestEstimate(navProjected.payload, navProjected.context)
    );
  });

  test("exposes rendered entries in wire order without changing continue or retake totals", () => {
    const payload = createDemoController().payload();
    const continueState = stateWith(payload);
    const continueProjection = projectNextRequest(continueState);
    expect(continueProjection.context.operation).toBe("continue");
    const estimates = [
      nextRequestEstimate(continueProjection.payload, continueProjection.context)
    ];

    const retakeState = stateWith(payload);
    const target = payload.path.at(-1)!;
    openRetakeComposer(retakeState, target.id, "Make the lantern answer Maren.", { kind: "retake" });
    const retakeProjection = projectNextRequest(retakeState);
    expect(retakeProjection.context.operation).toBe("retake");
    estimates.push(nextRequestEstimate(retakeProjection.payload, retakeProjection.context));

    for (const estimate of estimates) {
      const rendered = renderPromptPlan(estimate.plan.prompt);
      expect(estimate.messages).toEqual(rendered);
      expect(estimate.messages).toHaveLength(estimate.plan.entries.length);

      const breakdown = { voice: 0, facts: 0, recent: 0, summary: 0, memory: 0, note: 0, visual: 0 };
      let total = 0;
      for (let index = 0; index < estimate.plan.entries.length; index += 1) {
        const entry = estimate.plan.entries[index]!;
        const message = estimate.messages[index]!;
        expect(message).toEqual(rendered[index]);
        expect(message).toEqual({
          role: entry.turn.role,
          content: entry.turn.blocks
            .filter((block): block is Exclude<typeof block, { kind: "image" }> => block.kind !== "image")
            .map((block) => block.text)
            .join("")
        });
        const tokens = estimateTokens(message.content) + 4;
        expect(estimate.messageTokenCounts[index]).toBe(tokens);
        breakdown[entry.category] += tokens;
        total += tokens;
      }

      expect(estimate.breakdown).toEqual(breakdown);
      expect(estimate.messageTokenCounts).toHaveLength(estimate.messages.length);
      expect(estimate.tokens).toBe(total);
    }
  });

  test("preserves focused identity when a pending take has no bytes that can land", () => {
    const cases = [
      { kind: "direct", parentId: "p7", partNumber: 8 },
      { kind: "retake", parentId: "p11", partNumber: 12 }
    ] as const;

    for (const item of cases) {
      for (const text of ["", "  \n\t  "]) {
        const payload = createDemoController().payload();
        const state = stateWith(payload);
        const stream: StreamView = {
          targetId: `pending-${item.kind}`,
          parentId: item.parentId,
          append: false,
          startedAt: STREAM_STARTED_AT,
          instruction: `Start the ${item.kind} line.`,
          text,
          partNumber: item.partNumber
        };
        state.stream = stream;
        const visibleView = createStoryViewModel(payload, stream);
        state.focusIndex = rowIndexForNode(visibleView, stream.targetId);

        const projected = projectNextRequest(state, visibleView);

        expect(state.focusIndex >= 0).toBeTrue();
        expect(projected.payload).toBe(payload);
        expect(projected.context.targetId).toBe(payload.path.at(-1)?.id);
        expect(nextRequestEstimate(projected.payload, projected.context))
          .toEqual(landedEstimate(state, payload));
      }
    }
  });

  test("structural focus falls back to the projected endpoint child", () => {
    const controller = createDemoController();
    const payload = controller.payload();
    const state = stateWith(payload);
    const leaf = payload.path.at(-1)!;
    const stream: StreamView = {
      targetId: "stream-endpoint-child",
      parentId: leaf.id,
      append: false,
      startedAt: STREAM_STARTED_AT,
      instruction: "Continue beyond the named endpoint.",
      text: "The new line opened beyond the storm."
    };
    state.stream = stream;
    const visibleView = createStoryViewModel(payload, stream);
    const landed = controller.createChild(leaf.id, stream.instruction, stream.text);
    const landedView = createStoryViewModel(landed);

    for (const kind of ["chapter-divider", "chapter-summary"] as const) {
      const visibleFocus = visibleView.rows.findIndex((row) => row.kind === kind);
      const rowId = visibleView.rows[visibleFocus]?.id;
      const landedFocus = landedView.rows.findIndex((row) => row.id === rowId);
      expect(visibleFocus >= 0).toBeTrue();
      expect(landedFocus >= 0).toBeTrue();
      state.focusIndex = visibleFocus;

      const projected = projectNextRequest(state, visibleView);
      const landedState = {
        ...state,
        payload: landed,
        stream: null,
        focusIndex: landedFocus
      };
      const afterLanding = projectNextRequest(landedState, landedView);

      expect(projected.context.targetId).toBe(stream.targetId);
      expect(afterLanding.context.targetId).toBe(landed.path.at(-1)?.id);
      expectEstimateTotals(
        nextRequestEstimate(projected.payload, projected.context),
        nextRequestEstimate(afterLanding.payload, afterLanding.context)
      );
    }
  });

  test("whitespace-only streams do not project bytes that cannot land", () => {
    const payload = createDemoController().payload();
    const state = stateWith(payload);
    const leaf = payload.path.at(-1)!;
    for (const append of [false, true]) {
      state.stream = {
        targetId: append ? leaf.id : "whitespace-take",
        parentId: leaf.parentId,
        append,
        startedAt: STREAM_STARTED_AT,
        instruction: "",
        text: "  \n\t  "
      };
      const projected = projectNextRequest(state);
      expect(projected.payload).toBe(payload);
      expect(nextRequestEstimate(projected.payload, projected.context))
        .toEqual(landedEstimate(state, payload));
    }
  });
});
