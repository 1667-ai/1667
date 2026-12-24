import { createDemoController, demoStoryApi } from "../../../client/demo.js";
import type { ReadingPositionsApi } from "../../../client/reading-positions-api.js";
import { createReadingPositionSync } from "../story/reading-position-sync.js";
import type { ConnectionState } from "./connection.js";

/**
 * `1667 web --demo`: the TUI's own demo fixture (`client/demo.ts`), run in
 * the page. The server has no project and no worker in this mode, so nothing
 * here reaches it: stories, generation, and reading positions all live in
 * this tab's memory and go away on reload, like the TUI demo's.
 *
 * Loaded with a dynamic `import()` from `app/connection.ts`, so the fixture
 * is its own chunk and a normal run never downloads it.
 */
export function demoConnection(): Extract<ConnectionState, { kind: "connected" }> {
  const positions = new Map<string, string>();
  const readingPositionsApi: ReadingPositionsApi = {
    load: async () => Object.fromEntries(positions),
    set: async (storyId, partId) => {
      if (partId === null) positions.delete(storyId);
      else positions.set(storyId, partId);
    }
  };
  return {
    kind: "connected",
    status: { project: "demo", projectName: "demo", version: "demo" },
    api: demoStoryApi(createDemoController()),
    readingPositions: createReadingPositionSync(readingPositionsApi),
    // The demo never archives a mutation, so it has no recovery warning to
    // dismiss.
    dismissArchivedMutation: async () => undefined
  };
}
