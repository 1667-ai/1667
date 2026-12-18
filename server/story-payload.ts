import { activePath, computeRollups } from "../shared/story-tree.js";
import type { NodeStub, Story, StoryNode, StoryPathNode, StoryPayload } from "../shared/types.js";
import { MAX_AUTHORS_NOTE_CHARS, storedAuthorsNoteDepth } from "../shared/authors-note.js";
import { MAX_AUTHOR_BRIEF_CHARS, storedAuthorBrief } from "../shared/author-brief.js";
import { humanEditIsMeaningful } from "../shared/human-edit.js";
import type { StoryAggregateVersion } from "../shared/story-aggregate-version.js";
import { nodeStubPreview, nodeStubTokens, nodeStubWords, reusableStoredRevisionId } from "./story-node-text.js";
import { textRevisionId } from "./story-format.js";
import { boundedString } from "./story-wire-validation.js";
import { asidePresenceFromIndex } from "../shared/aside.js";
import { allAsideSessionRefs, visibleLegacyAsideSessionId } from "./aside-session-store.js";

/** Projects a domain `StoryNode` to the wire-only `StoryPathNode` shape:
 *  the same take the reader already has, minus its Generation Record id
 *  list (only a count travels — see `StoryPathNode`). Used for
 *  `StoryPayload.path` below and for `getTakeLine` (server/stories.ts),
 *  the one other read that hands a take's own prose back this same way. */
export function toStoryPathNode(node: StoryNode): StoryPathNode {
  const { generationRecordIds, ...rest } = node;
  return {
    ...rest,
    ...(generationRecordIds === undefined || generationRecordIds.length === 0
      ? {}
      : { generationRecordCount: generationRecordIds.length }),
    ...(node.attribution == null ? {} : {
      attribution: { ...node.attribution, ranges: node.attribution.ranges.map((range) => ({ ...range })) }
    }),
    ...(node.rewrittenSpans === undefined ? {} : {
      rewrittenSpans: node.rewrittenSpans.map((range) => ({ ...range }))
    }),
    ...(node.imageAttachments === undefined ? {} : {
      imageAttachments: node.imageAttachments.map((attachment) => ({ ...attachment }))
    })
  };
}

export function buildStoryPayload(
  story: Story,
  aggregateVersion?: StoryAggregateVersion
): StoryPayload {
  const rollups = computeRollups(story);
  const checked = story.factConsistencyRunId != null;
  const authorsNote = story.authorsNote === undefined || story.authorsNote === ""
    ? undefined
    : boundedString(story.authorsNote, "story.authorsNote", MAX_AUTHORS_NOTE_CHARS);
  const authorsNoteDepth = storedAuthorsNoteDepth(authorsNote, story.authorsNoteDepth);
  const canonicalBrief = storedAuthorBrief(story.authorBrief);
  const authorBrief = canonicalBrief === undefined
    ? undefined
    : boundedString(canonicalBrief, "story.authorBrief", MAX_AUTHOR_BRIEF_CHARS);
  // Project the text-free refs against the current tree. A restored take can
  // reattach a pruned session from its immutable origin anchor without any
  // session-object read.
  const asideRefs = allAsideSessionRefs(story);
  const asideSessionRefs = asideRefs.filter((ref) => ref.anchor !== null);
  const asideUnanchoredSessionRefs = asideRefs.filter((ref) => ref.anchor === null);
  const virtualLegacySessionId = visibleLegacyAsideSessionId(story, asideRefs);
  const indexedAsidePresence = asidePresenceFromIndex({
    schemaVersion: 2,
    sessions: asideSessionRefs,
    unanchored: asideUnanchoredSessionRefs
  });
  const asidePresence = asideRefs.length === 0 && virtualLegacySessionId === null
    ? undefined
    : {
        ...indexedAsidePresence,
        unanchoredCount: indexedAsidePresence.unanchoredCount
          + (virtualLegacySessionId === null ? 0 : 1)
      };
  return {
    id: story.id,
    title: story.title,
    createdAt: story.createdAt,
    updatedAt: story.updatedAt,
    ...(story.origin === undefined ? {} : { origin: { ...story.origin } }),
    ...(authorsNote === undefined ? {} : { authorsNote }),
    ...(authorsNoteDepth === undefined ? {} : { authorsNoteDepth }),
    ...(authorBrief === undefined ? {} : { authorBrief }),
    ...(story.advisorDescriptions === undefined ? {} : { advisorDescriptions: story.advisorDescriptions }),
    ...(story.phraseBias === undefined || story.phraseBias.length === 0
      ? {}
      : { phraseBias: story.phraseBias.map((entry) => ({ ...entry })) }),
    ...(story.bannedStrings === undefined || story.bannedStrings.length === 0
      ? {}
      : { bannedStrings: [...story.bannedStrings] }),
    ...(story.firstChapterTitle === undefined || story.firstChapterTitle === ""
      ? {}
      : { firstChapterTitle: story.firstChapterTitle }),
    ...(story.factsBudgetTokens === undefined ? {} : { factsBudgetTokens: story.factsBudgetTokens }),
    ...(story.asideDocumentId !== undefined && story.asideDocumentId !== null
      ? { hasAside: true as const }
      : {}),
    ...(checked
      ? { hasFactConsistencyRun: true as const }
      : {}),
    ...(asideRefs.length > 0 || virtualLegacySessionId !== null
      ? { hasAsideSessions: true as const }
      : {}),
    ...(asidePresence === undefined ? {} : { asidePresence }),
    nodes: story.nodes.map((node): NodeStub => {
      const rollup = rollups.get(node.id);
      if (rollup === undefined) throw new Error(`Missing rollup for node: ${node.id}`);
      const base = {
        id: node.id,
        ...(checked ? { revisionId: reusableStoredRevisionId(node) ?? textRevisionId(node.text) } : {}),
        parentId: node.parentId,
        preview: nodeStubPreview(node),
        words: nodeStubWords(node),
        tokens: nodeStubTokens(node),
        childCount: rollup.childCount,
        leafCount: rollup.leafCount,
        lastTouched: rollup.lastTouched,
        ...(node.updatedAt === undefined ? {} : { updatedAt: node.updatedAt }),
        ...(node.human === undefined ? {} : { human: node.human }),
        ...(node.tokenProbabilities === undefined ? {} : { tokenProbabilities: node.tokenProbabilities }),
        ...(node.generationRecordIds === undefined || node.generationRecordIds.length === 0
          ? {}
          : { generationRecordCount: node.generationRecordIds.length }),
        ...(node.reasoning === undefined ? {} : { reasoning: node.reasoning }),
        ...(node.imageAttachments === undefined ? {} : { images: true as const }),
        ...(humanEditIsMeaningful(node.attribution) ? { editedByUser: true as const } : {}),
        hasInstruction: node.instruction.trim().length > 0,
        activeChildId: node.activeChildId
      };
      if (node.chapterBreakId !== undefined) return {
        ...base,
        role: "summary",
        text: node.text,
        instruction: node.instruction,
        chapterBreakId: node.chapterBreakId,
        coveredExtent: node.coveredExtent === undefined ? undefined : { ...node.coveredExtent },
        madeAt: node.madeAt,
        ...(node.editedByUser === undefined ? {} : { editedByUser: node.editedByUser })
      };
      return { ...base, ...(node.role === undefined ? {} : { role: node.role }) };
    }),
    // Shallow copies keep handlers from mutating store state through the
    // response; structuredClone here cost ~29ms on 20k-part paths.
    path: activePath(story).map(toStoryPathNode),
    activeRootId: story.activeRootId,
    tags: story.tags.map((tag) => ({ ...tag })),
    recentNodeIds: [...story.recentNodeIds],
    facts: story.facts.map((fact) => ({
      ...fact,
      keys: [...fact.keys],
      states: fact.states.map(state => checked && "text" in state
        ? { ...state, revisionId: textRevisionId(state.text) }
        : { ...state })
    })),
    chapterBreaks: story.chapterBreaks.map((chapterBreak) => ({ ...chapterBreak })),
    ...(aggregateVersion === undefined ? {} : {
      aggregateVersion: structuredClone(aggregateVersion)
    })
  };
}
