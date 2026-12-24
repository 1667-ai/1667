import type { FrameDeadlineCollector } from "../animation-deadline.js";
import type { HitRows, HitTarget } from "../hit.js";
import type { NextRequestContext, NextRequestEstimate } from "../../../shared/request-projection.js";
import {
  breakdownFromPerMessage,
  formatTokensEstimate,
  formatTokensGraded,
  formatTokensScaled,
  resolveTokenCount,
  totalWithVisualTokens,
  type ResolvedTokenCount
} from "../rail.js";
import { imageAttachmentLabel, imageMediaTypeLabel } from "../../../shared/image-attachment.js";
import {
  activationNotices,
  requestEntrySource as entrySource,
  substitutionNotices,
  tokenSourceLabel
} from "../../../shared/request-document-model.js";
import { formatImageBytes } from "../draft-image.js";
import { wrapText } from "../wrap.js";
import type { PromptTokenCount, TokenCountGrade } from "../../../shared/tokenize-source.js";
import type { RequestViewerState, StoryScreenState } from "../state.js";
import {
  fitLine,
  segment,
  truncate,
  visibleWidth,
  type FrameComposition,
  type FrameLine
} from "./story/frame.js";
import { renderConnectionBanner } from "./connection-banner.js";
import { renderSurfaceBreadcrumb } from "./surface-breadcrumb.js";
import { tagGlyph, tagRole } from "../tag-presentation.js";
import {
  messageDocumentRows,
  noticeSection,
  renderRequestDocumentShell,
  titleRule,
  type RequestDocumentRow
} from "./request-document.js";

export interface RequestViewerFrame extends FrameComposition {
  hitRows: HitRows;
  request: RequestViewerState;
}

/** Connect the document to the story renderer without adding another story layout path. */
export function renderRequestViewerScreen(
  state: StoryScreenState,
  request: RequestViewerState,
  context: NextRequestContext,
  estimate: NextRequestEstimate,
  width: number,
  height: number,
  deadlines?: FrameDeadlineCollector,
  /** The lane's freshest answer for this exact projection, already
   *  freshness-checked by the caller — null when there is none to trust yet. */
  count: PromptTokenCount | null = null
) {
  const frame = renderRequestViewer(state, context, estimate, request, width, height, count);
  if (state.toast && frame.lines.length >= 2) {
    const row = frame.lines.length - 2;
    frame.lines[row] = fitLine([segment(truncate(" " + state.toast, width), "focus / accent")], width);
    frame.hitRows[row] = null;
  }
  return {
    lines: state.connection.down
      ? renderConnectionBanner(frame.lines, { ...state, hitRows: frame.hitRows }, width, deadlines)
      : frame.lines,
    selectable: frame.selectable,
    derived: {
      hitRows: frame.hitRows,
      viewScroll: state.viewScroll,
      viewScrollDelta: state.viewScrollDelta,
      lastViewportStart: state.lastViewportStart,
      composerScrollTop: state.composerScrollTop,
      editorScrollTop: state.editorScrollTop,
      keysScrollTop: state.keysScrollTop,
      composerSelectionProjection: null,
      storySelectionProjection: null,
      map: state.map,
      request: frame.request,
      record: state.record
    }
  };
}

export type RequestViewerStory =
  Pick<StoryScreenState, "payload" | "model" | "contextWindow">;

/** Render the provider-neutral request plan as one terminal document.
 *  `count` is the lane's freshest answer for this exact projection, already
 *  freshness-checked by the caller — null renders every number as today's
 *  plain estimate. */
export function renderRequestViewer(
  story: RequestViewerStory,
  context: NextRequestContext,
  estimate: NextRequestEstimate,
  request: RequestViewerState,
  width: number,
  height: number,
  count: PromptTokenCount | null = null
): RequestViewerFrame {
  if (request.source !== undefined) return renderMemorySource(story, request, request.source, width, height);
  const resolved = resolveTokenCount(estimate, count);
  const header = requestHeader(context, estimate, story.model, story.contextWindow, width, resolved, count);
  const cursor = Math.max(0, Math.min(Math.max(0, estimate.messages.length - 1), request.cursor));
  const body = requestBody(estimate, width, cursor, resolved);
  const footer: FrameLine[] = [
    [segment("─".repeat(Math.max(0, width)), "chrome")],
    requestBreadcrumb(story, estimate, cursor, width)
  ];
  const shell = renderRequestDocumentShell({
    header,
    body: body.rows,
    footer,
    width,
    height,
    scrollTop: request.scrollTop,
    reveal: body.starts[cursor] ?? 0,
    revealAtStart: cursor === 0
  });
  return {
    lines: shell.lines,
    selectable: null,
    hitRows: shell.hitRows,
    request: { ...request, cursor, scrollTop: shell.scrollTop }
  };
}

function renderMemorySource(
  story: RequestViewerStory,
  request: RequestViewerState,
  source: NonNullable<RequestViewerState["source"]>,
  width: number,
  height: number
): RequestViewerFrame {
  const index = story.payload.path.findIndex((part) => part.id === source.partId);
  const content = story.payload.path[index]?.text ?? "This part is no longer on the selected story line.";
  const shell = renderRequestDocumentShell({
    header: [titleRule(index < 0 ? "Memory" : `Memory ━ Part ${index + 1}`, width)],
    body: wrapText(content, [], Math.max(1, width - 4)).map(({ text }) => ({
      line: [segment("  "), segment(text, "prose")], target: null
    })),
    footer: [[
      segment(" ↑↓ scroll · ", "chrome"),
      segment("esc back to request", "focus / accent", { kind: "action", action: "cancel" })
    ]],
    width, height, scrollTop: source.scrollTop, reveal: 0, revealAtStart: true
  });
  return {
    lines: shell.lines,
    hitRows: shell.hitRows,
    selectable: null,
    request: { ...request, source: { ...source, scrollTop: shell.scrollTop } }
  };
}

/** C-02: the surface keeps its mode cell and its tether back to the story.
 *  The viewer used to end on a bare keyline, so `REQUEST` never named itself
 *  and nothing on screen said which story you were inspecting. */
function requestBreadcrumb(
  story: RequestViewerStory,
  estimate: NextRequestEstimate,
  cursor: number,
  width: number
): FrameLine {
  const leafId = story.payload.path.at(-1)?.id ?? null;
  const tag = story.payload.tags.find((item) => item.nodeId === leafId) ?? null;
  const total = estimate.messages.length;
  const narrow = width < 100;
  const keys: FrameLine = [
    segment("↑", "chrome", { kind: "action", action: "focus-previous" }),
    segment("↓", "chrome", { kind: "action", action: "focus-next" }),
    segment(" message", "chrome"),
    segment(" · ", "chrome"),
    segment("⇧↑↓ scroll", "chrome"),
    ...(narrow ? [] : [segment(" · ", "chrome"), segment("g/G ends", "chrome")]),
    segment(" · ", "chrome"),
    segment("esc close", "focus / accent", { kind: "action", action: "cancel" })
  ];
  return renderSurfaceBreadcrumb({
    mode: "REQUEST",
    scope: narrow ? "next" : "next request",
    title: story.payload.title,
    identity: tag === null ? "" : `${tagGlyph(tag.status)} ${tag.name}`,
    identityRole: tagRole(tag),
    crumb: total === 0 ? "no messages" : `message ${cursor + 1}/${total}`,
    keys,
    width
  });
}

function requestHeader(
  context: NextRequestContext,
  estimate: NextRequestEstimate,
  model: string,
  contextWindow: number | null,
  width: number,
  resolved: ResolvedTokenCount,
  count: PromptTokenCount | null
): FrameLine[] {
  const totalWithVisual = totalWithVisualTokens(estimate, resolved, count);
  const window = contextWindow === null ? "unknown" : formatTokensScaled(contextWindow);
  const boundary = estimate.plan.requiresEcho
    ? "boundary echo"
    : estimate.messages.at(-1)?.role === "assistant" ? "assistant prefill" : "new passage";
  const routePrefix = ` operation ${context.operation} · model `;
  const windowAndBoundary = ` · context window ${window} · ${boundary}`;
  // The provenance statement yields before it would cost the model name its
  // last visible cell — the same width budget the neighbouring segments use,
  // widest candidate first (see requestValue in context-meter.ts).
  const suffixCandidates = [
    ` · context window ${window} · ${tokenSourceLabel(totalWithVisual.totalGrade)} · ${boundary}`,
    windowAndBoundary
  ];
  const routeSuffix = suffixCandidates.find((candidate) =>
    width - visibleWidth(routePrefix) - visibleWidth(candidate) >= 1
  ) ?? windowAndBoundary;
  const modelWidth = Math.max(0, width - visibleWidth(routePrefix) - visibleWidth(routeSuffix));
  const breakdown = { ...breakdownFromPerMessage(estimate.plan.entries, resolved.perMessage), visual: estimate.breakdown.visual };
  const lines: FrameLine[] = [
    titleRule(
      `next request ━ ${estimate.messages.length} messages ━ ${formatTokensGraded(totalWithVisual.total, totalWithVisual.totalGrade)}`,
      width
    ),
    [
      segment(routePrefix, "chrome"),
      segment(truncate(model, modelWidth), "chrome"),
      segment(routeSuffix, "chrome")
    ],
    [segment(
      ` voice ${formatTokensGraded(breakdown.voice, resolved.perMessageGrade)}`
        + ` · facts ${formatTokensGraded(breakdown.facts, resolved.perMessageGrade)}`
        + (breakdown.memory > 0 ? ` · memory ${formatTokensGraded(breakdown.memory, resolved.perMessageGrade)}` : "")
        + ` · note ${formatTokensGraded(breakdown.note, resolved.perMessageGrade)}`
        + ` · story ${formatTokensGraded(breakdown.recent, resolved.perMessageGrade)}`
        + ` · summaries ${formatTokensGraded(breakdown.summary, resolved.perMessageGrade)}`
        + (breakdown.visual > 0 ? ` · images ${formatTokensEstimate(breakdown.visual)}` : ""),
      "chrome"
    )]
  ];
  return lines.map((line) => fitLine(line, width));
}

function requestBody(
  estimate: NextRequestEstimate,
  width: number,
  cursor: number,
  resolved: ResolvedTokenCount
): { rows: RequestDocumentRow[]; starts: number[] } {
  const rows: RequestDocumentRow[] = [
    ...noticeSection("substitutions", substitutionNotices(estimate), width),
    ...noticeSection("activations", activationNotices(estimate), width)
  ];
  const starts: number[] = [];
  // Counts every image across the whole prompt in wire order, matching the
  // composer's own row numbering (shared/image-attachment.ts's
  // imageAttachmentLabel) rather than resetting per message.
  let imageOrdinal = 0;
  for (const [index, message] of estimate.messages.entries()) {
    starts.push(rows.length);
    const entry = estimate.plan.entries[index]!;
    const selected = index === cursor;
    const target: HitTarget = {
      kind: "list",
      index,
      rowId: requestRowIdentity(entry),
      selected
    };
    const source = entrySource(entry);
    const messagePrefix = ` ${String(index + 1).padStart(2, "0")} ${message.role.toUpperCase()} · ${entry.category} · `;
    const tokenSuffix = ` · ${formatTokensGraded(resolved.perMessage[index]!, resolved.perMessageGrade)}`;
    const sourceWidth = Math.max(
      0,
      width - visibleWidth(messagePrefix) - visibleWidth(tokenSuffix)
    );
    // The selected header is an inverted block, not tinted prose: prose ink on
    // the accent is light on light in every warm theme.
    const selection = selected
      ? { background: "focus / accent" as const, bold: true }
      : {};
    const header: FrameLine = [
      {
        ...segment(messagePrefix, selected ? "background" : "focus / accent", target),
        ...selection
      },
      {
        ...segment(truncate(source, sourceWidth), selected ? "background" : "focus / accent", target),
        ...selection
      },
      segment(tokenSuffix, "chrome", target)
    ];
    // Image blocks carry no text (shared/prompt-plan.ts's ImagePromptBlock
    // has no `text` field), so `message.content` never describes them. This
    // renders their metadata explicitly, one row per image, ahead of the
    // wrapped text — and never a data URL: only the position, media type,
    // dimensions, byte length, and an estimated token count, the same
    // closed metadata shape the story bundle itself stores.
    const extraRows: RequestDocumentRow[] = [];
    if (entry.category === "memory") {
      entry.sources.forEach(({ partId, partNumber }, index) => {
        const link: HitTarget = { kind: "action", action: "open-memory-source", rowId: partId, index };
        extraRows.push({
          line: [segment(`  ${index + 1} ↗ read Part ${partNumber}`, "focus / accent", link)],
          target: link
        });
      });
    }
    for (const block of entry.turn.blocks) {
      if (block.kind !== "image") continue;
      imageOrdinal += 1;
      const attachment = block.image;
      const tokens = estimate.imageTokens.get(attachment.objectId);
      const label = `[${imageAttachmentLabel(imageOrdinal - 1)} · ${imageMediaTypeLabel(attachment.mediaType)}`
        + ` · ${attachment.width}×${attachment.height} · ${formatImageBytes(attachment.byteLength)}`
        + (tokens !== undefined && tokens > 0 ? ` · ${formatTokensEstimate(tokens)} tokens` : "")
        + "]";
      for (const wrapped of wrapText(label, [], Math.max(1, width - 4))) {
        extraRows.push({
          line: [segment("  ", "chrome"), segment(wrapped.text, "focus / accent")],
          target: null
        });
      }
    }
    rows.push(...messageDocumentRows(target, header, message.content, width, extraRows));
  }
  if (rows.length === 0) rows.push({ line: [segment(" no prompt messages", "prose · dim")], target: null });
  return { rows, starts };
}

function requestRowIdentity(entry: NextRequestEstimate["plan"]["entries"][number]): string {
  return `request:${JSON.stringify([
    entry.category,
    entry.turn.role,
    entry.turn.blocks.map((block) => block.kind),
    entry.partId ?? null
  ])}`;
}
