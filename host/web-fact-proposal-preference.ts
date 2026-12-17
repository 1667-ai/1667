import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { ServiceError } from "../server/errors.js";
import { readJsonBody } from "../server/http.js";
import { resolveMachineTierRootPath } from "../server/machine-tier.js";
import { writeDurableAtomic } from "../server/story-lifecycle.js";
import { isStoryId } from "../server/story-v5-strict.js";
import type { Route, RouteResponse } from "./web-server.js";

function json(status: number, value: unknown): RouteResponse {
  return { status, contentType: "application/json; charset=utf-8", body: JSON.stringify(value) };
}

/** A new web port gets a new browser origin. Keep the opt-in on this
 * machine, scoped to the project and story. Store no story text. */
export const factProposalPreferenceRoute: Route = {
  match: (pathname) => {
    const match = /^\/api\/fact-proposal-preference\/([^/]+)$/u.exec(pathname);
    return match === null ? null : { storyId: match[1]! };
  },
  methods: new Set(["GET", "PUT"]),
  requireBearer: true,
  handle: async (context, request, params) => {
    const storyId = params.storyId!;
    if (!isStoryId(storyId)) return json(400, { error: "Invalid story id." });
    const key = createHash("sha256").update(context.projectLabel).update("\0").update(storyId).digest("hex");
    const directory = join(await resolveMachineTierRootPath(), "fact-proposals");
    const file = join(directory, key);
    if (request.method === "GET") {
      try {
        return json(200, { enabled: await readFile(file, "utf8") === "on" });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return json(200, { enabled: false });
        throw error;
      }
    }
    let body;
    try {
      body = await readJsonBody(request, undefined, 1024);
    } catch (error) {
      return json(error instanceof ServiceError ? error.status : 500, { error: "Invalid preference." });
    }
    if (typeof body.enabled !== "boolean") return json(400, { error: "Expected a boolean preference." });
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeDurableAtomic(file, body.enabled ? "on" : "off");
    return json(200, { enabled: body.enabled });
  }
};
