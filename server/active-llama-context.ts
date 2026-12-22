import type { SettingsView } from "../shared/settings-v2-types.js";
import type { GenerationSettings } from "../shared/types.js";
import { detectLlamaCapacity } from "./llama-capacity.js";
import { providerRuntimeFor } from "./provider-runtime.js";
import type { SettingsRuntimeResolver } from "./settings-runtime-resolver.js";
import {
  resolveSettingsRuntimeSnapshot, settingsRuntimeSnapshotActiveDocument, type SettingsRuntimeSnapshot
} from "./settings-runtime-snapshot.js";
import { effectiveSettingsStateRevision } from "./settings-state-validation.js";

type EditableView = Extract<SettingsView, { editable: true }>;

/** Session observations belong to one active revision. A settings read can
 * update the displayed discovery metadata without writing a Settings file. */
export class ActiveLlamaContext {
  private revision = 0;
  private windows = new Map<string, number>();
  private ticket = 0;

  apply(snapshot: SettingsRuntimeSnapshot, modelId: string, settings: GenerationSettings, fresh?: number | null): void {
    if (providerRuntimeFor(settings).preset !== "llama-cpp") return;
    const model = settingsRuntimeSnapshotActiveDocument(snapshot).models[modelId]!;
    const revision = effectiveSettingsStateRevision(snapshot.state);
    if (fresh && revision >= this.revision) {
      // An advisor request can be the first observation after activation.
      ++this.ticket;
      if (revision !== this.revision) this.windows.clear();
      this.revision = revision;
      this.windows.set(modelId, fresh);
    }
    const detected = fresh ?? (revision === this.revision ? this.windows.get(modelId) : undefined) ?? model.discovered.contextWindow;
    if (detected === undefined) return;
    settings.contextWindow = Math.min(model.overrides.contextWindow ?? detected, detected);
  }

  async refresh(
    view: EditableView,
    readSnapshot: () => Promise<SettingsRuntimeSnapshot>,
    resolver: SettingsRuntimeResolver
  ): Promise<EditableView> {
    const ticket = ++this.ticket;
    if (view.pendingRevision === null
      && !Object.values(view.document.connections).some((connection) => connection.preset === "llama-cpp")) {
      return view;
    }
    // Missing credentials must not prevent the writer from opening Settings.
    const snapshot = await readSnapshot().catch(() => null);
    if (!snapshot || view.activeRevision !== effectiveSettingsStateRevision(snapshot.state)) return view;
    const document = settingsRuntimeSnapshotActiveDocument(snapshot);
    const windows = view.activeRevision === this.revision ? new Map(this.windows) : new Map<string, number>();
    const requests = new Map<string, ReturnType<typeof detectLlamaCapacity>>();
    const models = { ...view.document.models };
    let effectiveProseSlots: number | undefined;
    await Promise.all((["default", "prose", "utility"] as const).map(async (purpose) => {
      const profile = document.profiles[document.routing[purpose] ?? document.routing.default]!;
      const model = document.models[profile.modelId]!;
      if (document.connections[model.connectionId]!.preset !== "llama-cpp") return;
      let runtime;
      try {
        runtime = resolveSettingsRuntimeSnapshot(snapshot, resolver, purpose);
      } catch {
        // A transport can be unavailable for execution but valid for editing.
        return;
      }
      const { modelId, connectionId } = runtime.route;
      const key = JSON.stringify([connectionId, runtime.settings.model]);
      const request = requests.get(key) ?? detectLlamaCapacity(runtime.settings);
      requests.set(key, request);
      const capacity = await request;
      if (purpose === "prose" && capacity && capacity.slots > 1) effectiveProseSlots = capacity.slots;
      const detected = capacity?.contextWindow ?? windows.get(modelId) ?? model.discovered.contextWindow;
      if (!detected) return;
      windows.set(modelId, detected);
      if (purpose !== "utility") {
        const effective = purpose === "default" ? view.effective : view.effectiveProse;
        effective.contextWindow = Math.min(model.overrides.contextWindow ?? detected, detected);
      }
      if (view.pendingRevision === null) {
        const previous = models[modelId]!;
        models[modelId] = { ...previous, discovered: { ...previous.discovered, contextWindow: detected } };
      }
    }));
    if (ticket === this.ticket && view.activeRevision >= this.revision) {
      this.revision = view.activeRevision;
      this.windows = windows;
    }
    return { ...view, document: { ...view.document, models }, ...(effectiveProseSlots && { effectiveProseSlots }) };
  }
}
