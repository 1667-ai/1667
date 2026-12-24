import { searchAvailable } from "./available.js";
import { registerCommands } from "../palette/registry.js";

registerCommands([
  {
    id: "concept-tags",
    title: "concept tags",
    description: "browse saved tags or analyze prose",
    section: "view",
    available: ({ state }) => searchAvailable(state) && state.connection.kind === "connected" && !!state.connection.api.storyConcepts,
    run: ({ actions }) => actions.overlay.open("concepts")
  },
  {
    id: "search",
    title: "search",
    description: "search this story or the whole vault",
    section: "view",
    shortcut: "/",
    available: ({ state }) => searchAvailable(state),
    run: ({ actions }) => actions.overlay.open("search")
  }
]);
