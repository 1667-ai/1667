import { factProposalPreference } from "./fact-proposal-preference.js";
import { ServiceError } from "../server/errors.js";
import { readJsonBody } from "../server/http.js";
import { isStoryId } from "../server/story-v5-strict.js";
import type { Route, RouteResponse } from "./web-server.js";

function json(status: number, value: unknown): RouteResponse {
  return { status, contentType: "application/json; charset=utf-8", body: JSON.stringify(value) };
}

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
    const preference = factProposalPreference(context.factProposalProject);
    if (request.method === "GET") return json(200, { enabled: await preference(storyId) });
    let body;
    try {
      body = await readJsonBody(request, undefined, 1024);
    } catch (error) {
      return json(error instanceof ServiceError ? error.status : 500, { error: "Invalid preference." });
    }
    if (typeof body.enabled !== "boolean") return json(400, { error: "Expected a boolean preference." });
    return json(200, { enabled: await preference(storyId, body.enabled) });
  }
};
