import { parseLocalModelCommand, type LocalModelStatus } from "../shared/local-model.js";
import { ServiceError } from "../server/errors.js";
import { readJsonBody } from "../server/http.js";
import type { Route, RouteResponse } from "./web-server.js";

const UNSUPPORTED: LocalModelStatus = {
  phase: { kind: "unsupported" }, choices: [], running: null, baseUrl: "", device: null
};

function json(status: number, value: unknown): RouteResponse {
  return { status, contentType: "application/json; charset=utf-8", body: JSON.stringify(value) };
}

/** `GET` reads the status, `POST` sends one `LocalModelCommand`. A command
 * only starts its work; the page then reads the status until it settles. */
export const localModelRoute: Route = {
  match: (pathname) => (pathname === "/api/local-model" ? {} : null),
  methods: new Set(["GET", "POST"]),
  requireBearer: true,
  handle: async (context, request) => {
    const service = context.localModel;
    if (service === null) return json(200, UNSUPPORTED);
    if (request.method === "POST") {
      let command;
      try {
        command = parseLocalModelCommand(await readJsonBody(request, undefined, 1_024));
      } catch (error) {
        return json(error instanceof ServiceError ? error.status : 500, { error: "Invalid command." });
      }
      if (command === null) return json(400, { error: "Invalid command." });
      try {
        await service.run(command);
      } catch (error) {
        return json(409, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    return json(200, await service.status());
  }
};
