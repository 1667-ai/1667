import type { StoryAggregateVersion } from "./story-aggregate-version.js";

/** A read of one committed model generation. An append changes genId on
 * the same part, so a part id alone cannot identify the take to read. */
export interface FactStateProposalTarget {
  readonly storyId: string;
  readonly partId: string;
  /** A rewrite saved as a new take has its own part id and no genId. */
  readonly genId: string | null;
}

export interface FactStateProposalRequest extends FactStateProposalTarget {
  /** In-place edits can retain the generation id. */
  readonly expectedTextHash: string;
  /** Bind the Fact names, tags and selected states to the same read. */
  readonly expectedAggregateVersion: StoryAggregateVersion;
}

export interface FactStateProposal {
  readonly factId: string;
  readonly stateId: string;
  readonly currentText: string;
  readonly text: string;
  readonly quote: string;
}
