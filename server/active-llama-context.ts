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
  private readonly pending = new Map<string, ReturnType<typeof detectLlamaCapacity>>();

  private remember(revision: number, modelId: string, detected: number): void {
    if (revision < this.revision) return;
    if (revision !== this.revision) this.windows.clear();
    this.revision = revision;
    this.windows.set(modelId, detected);
  }

  apply(snapshot: SettingsRuntimeSnapshot, modelId: string, settings: GenerationSettings, fresh?: number | null): void {
    if (providerRuntimeFor(settings).preset !== "llama-cpp") return;
    const model = settingsRuntimeSnapshotActiveDocument(snapshot).models[modelId]!;
    const revision = effectiveSettingsStateRevision(snapshot.state);
    if (fresh) this.remember(revision, modelId, fresh);
    const detected = fresh ?? (revision === this.revision ? this.windows.get(modelId) : undefined) ?? model.discovered.contextWindow;
    if (detected === undefined) return;
    settings.contextWindow = Math.min(model.overrides.contextWindow ?? detected, detected);
  }

  async refresh(
    view: EditableView,
    readSnapshot: () => Promise<SettingsRuntimeSnapshot>,
    resolver: SettingsRuntimeResolver
  ): Promise<EditableView> {
    if (view.pendingRevision === null
      && !Object.values(view.document.connections).some((connection) => connection.preset === "llama-cpp")) {
      return view;
    }
    // Missing credentials must not prevent the writer from opening Settings.
    const snapshot = await readSnapshot().catch(() => null);
    if (!snapshot || view.activeRevision !== effectiveSettingsStateRevision(snapshot.state)) return view;
    const document = settingsRuntimeSnapshotActiveDocument(snapshot);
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
      const key = JSON.stringify([view.activeRevision, connectionId, runtime.settings.model]);
      const request = this.pending.get(key) ?? detectLlamaCapacity(runtime.settings).finally(() => this.pending.delete(key));
      this.pending.set(key, request);
      const capacity = await request;
      if (purpose === "prose" && capacity && capacity.slots > 1) effectiveProseSlots = capacity.slots;
      if (capacity?.contextWindow) this.remember(view.activeRevision, modelId, capacity.contextWindow);
      const cached = view.activeRevision === this.revision ? this.windows.get(modelId) : undefined;
      const detected = capacity?.contextWindow ?? cached ?? model.discovered.contextWindow;
      if (!detected) return;
      if (purpose !== "utility") {
        const effective = purpose === "default" ? view.effective : view.effectiveProse;
        effective.contextWindow = Math.min(model.overrides.contextWindow ?? detected, detected);
      }
      if (view.pendingRevision === null) {
        const previous = models[modelId]!;
        models[modelId] = { ...previous, discovered: { ...previous.discovered, contextWindow: detected } };
      }
    }));
    return { ...view, document: { ...view.document, models }, ...(effectiveProseSlots && { effectiveProseSlots }) };
  }
}
