import type { LocalModelCommand, LocalModelStatus } from "../shared/local-model.js";

/** Browser-safe access to `/api/local-model`. No command reads the status. */
export async function callLocalModel(
  fetchImpl: typeof fetch,
  token: string,
  command?: LocalModelCommand
): Promise<LocalModelStatus> {
  const response = await fetchImpl("/api/local-model", {
    method: command === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(command === undefined ? {} : { body: JSON.stringify(command) })
  });
  if (response.status === 409) throw new Error((await response.json() as { error: string }).error);
  if (!response.ok) throw new Error(`1667 web: /api/local-model returned ${response.status}`);
  return await response.json() as LocalModelStatus;
}
