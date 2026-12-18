export type FactProposalPreference = (storyId: string, enabled?: boolean) => Promise<boolean>;

export function createFactProposalPreference(fetchImpl: typeof fetch, token: string): FactProposalPreference {
  return async (storyId, enabled) => {
    const response = await fetchImpl(`/api/fact-proposal-preference/${encodeURIComponent(storyId)}`, {
      method: enabled === undefined ? "GET" : "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(enabled === undefined ? {} : { body: JSON.stringify({ enabled }) })
    });
    if (!response.ok) throw new Error("Cannot access the Fact State proposal setting.");
    const result = await response.json() as { enabled?: unknown };
    if (typeof result.enabled !== "boolean") throw new Error("Invalid Fact State proposal setting.");
    return result.enabled;
  };
}
