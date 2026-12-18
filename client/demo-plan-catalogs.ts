import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import { OPENAI_CODEX_MODELS } from "@earendil-works/pi-ai/providers/openai-codex.models";
import type { DemoSubscriptionCatalogs } from "./demo-model-discovery.js";

/**
 * The bundled plan catalogs for the TUI demo. Only the TUI imports this
 * module: the web bundle also runs the demo fixture, and it must not carry
 * pi-ai (`scripts/release-sbom-web.ts`).
 */
export const DEMO_PLAN_CATALOGS: DemoSubscriptionCatalogs = {
  "openai-codex-responses": Object.values(OPENAI_CODEX_MODELS),
  "anthropic-subscription-messages": Object.values(ANTHROPIC_MODELS)
};
