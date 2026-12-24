export type ConceptScope = "saved" | "part" | "line" | "story";

export interface ConceptPassage {
  partId: string;
  excerpt: string;
  labels: string[];
}

export interface ConceptReport {
  enabled: boolean;
  passages: ConceptPassage[];
}

export function decodeConceptReport(value: unknown): ConceptReport {
  const report = value as ConceptReport;
  if (typeof report?.enabled !== "boolean" || !Array.isArray(report.passages)
    || report.passages.some(p => typeof p?.partId !== "string" || typeof p.excerpt !== "string"
      || !Array.isArray(p.labels) || p.labels.some(label => typeof label !== "string"))) {
    throw new Error("Invalid concept tag response.");
  }
  return report;
}
