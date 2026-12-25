import { createDurableMutationId } from "../../../shared/durable-mutation-id.js";
import type { LocalModelEndpoint } from "../../../shared/local-model.js";
import { SETTINGS_PROVIDER_CHOICES } from "../../../shared/settings-provider-choices.js";
import { buildSettingsSaveDocument } from "../../../shared/settings-save-document.js";
import { settingsTextDraftForView } from "../../../shared/settings-text-draft.js";
import type { AppActions } from "../app/actions.js";
import { retryWhenBusy } from "../app/busy-retry.js";
import type { AppState } from "../app/state.js";
import type { Store } from "../app/store.js";
import { pushToast } from "../app/toasts.js";
import { applyBaseUrl, applyModel, applyProviderChoice, type SettingsEdit } from "../settings/model.js";

/** Saves the model on this computer as the model that writes, the same way as
 * a writer who picks llama.cpp and types the address. */
export async function connectLocalModel(
  store: Store<AppState>,
  actions: AppActions,
  endpoint: LocalModelEndpoint
): Promise<void> {
  const { connection } = store.get();
  if (connection.kind !== "connected") return;
  const { api } = connection;
  const view = await retryWhenBusy(() => api.getSettings());
  if (!view.editable) throw new Error("the settings of this project cannot change.");
  const llamaCpp = SETTINGS_PROVIDER_CHOICES.find((choice) => choice.id === "llama-cpp")!;
  // Prose can have a Generation Profile of its own.
  let edit: SettingsEdit = { draft: settingsTextDraftForView(view, view.document.routing.prose), secrets: {} };
  const { baseUrl, model } = edit.draft.generation;
  // A model that was off and starts again keeps what the writer changed.
  if (baseUrl !== endpoint.baseUrl || model !== endpoint.model) {
    edit = applyProviderChoice(edit, llamaCpp);
    edit = applyBaseUrl(edit, endpoint.baseUrl);
    edit = applyModel(edit, endpoint.model, endpoint.contextTokens);
    const mutationId = createDurableMutationId();
    await retryWhenBusy(() => api.saveSettings({
      transportOperationId: crypto.randomUUID(),
      mutationId,
      expectedStateGeneration: view.stateGeneration,
      document: buildSettingsSaveDocument(edit.draft, null)
    }));
    if (store.get().settings.kind === "loaded") actions.settings.reloadIfClean();
    await actions.context.refreshRuntime();
  }
  pushToast(store, "The model is ready. 1667 writes with it now.");
}
