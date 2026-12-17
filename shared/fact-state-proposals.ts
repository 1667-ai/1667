/** A read of one committed model generation. An append changes genId on
 * the same part, so a part id alone cannot identify the take to read. */
export interface FactStateProposalRequest {
  readonly storyId: string;
  readonly partId: string;
  readonly genId: string;
}

export interface FactStateProposal {
  readonly factId: string;
  readonly stateId: string;
  readonly currentText: string;
  readonly text: string;
  readonly quote: string;
}
