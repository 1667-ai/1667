import type { GenerationSettings } from "../../shared/types.js";
import type { SettingsView } from "../../shared/settings-v2-types.js";
import {
  deriveContinuationRuntime,
  generationRouteKey,
  type GenerationRuntimeState
} from "../../shared/runtime-settings.js";
import type { StoryScreenState } from "./state.js";
import type { AppSource } from "./app.js";
import { isContextRejection } from "../../client/api-error.js";

export { deriveContinuationRuntime, deriveGenerationRuntime, generationRouteKey } from "../../shared/runtime-settings.js";

interface GenerationSettingsSource {
  settings: GenerationSettings;
  demo: boolean;
}

export async function refreshRejectedContext(
  state: Parameters<typeof applyGenerationSettings>[0], source: AppSource, error: unknown
): Promise<void> {
  if (!isContextRejection(error)) return;
  await refreshGenerationSettings(state, source);
}

export async function refreshGenerationSettings(
  state: Parameters<typeof applyGenerationSettings>[0], source: AppSource
): Promise<number | undefined> {
  const before = source.settingsView;
  const view = await source.api.getSettings().catch(() => null);
  if (!view || source.settingsView !== before) return;
  source.settingsView = view;
  applyGenerationSettings(state, source, view);
  return view.dataFormat === 2 ? view.effectiveProseSlots : undefined;
}

/** Keep every UI field derived from server settings on one update path. */
export function applyGenerationSettings(
  state: GenerationRuntimeState & Pick<StoryScreenState, "generationRoute">,
  source: GenerationSettingsSource,
  view: SettingsView
): void {
  source.settings = view.effective;
  Object.assign(state, deriveContinuationRuntime(view, source.demo));
  state.generationRoute = generationRouteKey(view.effectiveProse);
}
