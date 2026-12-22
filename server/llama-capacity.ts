import { MAX_SETTINGS_TOKEN_COUNT } from "../shared/settings-scalar-policy.js";
import type { GenerationSettings } from "../shared/types.js";
import { getProviderJson } from "./provider-json.js";
import { providerRoot, providerUrl } from "./provider-url.js";

export interface LlamaCapacity {
  readonly contextWindow: number | null;
  readonly catalogWindow?: number | null;
  readonly slots: number;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positive(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value)
    && value > 0 && value <= MAX_SETTINGS_TOKEN_COUNT ? value : null;
}

export function llamaModelContext(entry: Record<string, unknown>): number | null {
  return entry.owned_by === "llamacpp" && record(entry.meta) ? positive(entry.meta.n_ctx) : null;
}

/** A router can serve several models. Never load a model to inspect it or
 * attribute one model's slots to a different model. */
export async function readLlamaCapacity(
  settings: GenerationSettings, signal?: AbortSignal, deadline?: AbortSignal
): Promise<LlamaCapacity | null> {
  const requestSignal = signal && deadline ? AbortSignal.any([signal, deadline]) : signal ?? deadline;
  const read = async (url: string, allowPresetQuery = false) => {
    signal?.throwIfAborted();
    if (deadline?.aborted) return null;
    try {
      return await getProviderJson(settings, url, {}, { signal: requestSignal, allowPresetQuery, timeoutMs: 30_000 });
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  };
  const catalog = await read(providerUrl(settings, "models"));
  if (!record(catalog) || !Array.isArray(catalog.data)) return null;
  const models = catalog.data.filter(record);
  const selected = models.find((entry) => entry.id === settings.model)
    ?? models.find((entry) => settings.model && Array.isArray(entry.aliases) && entry.aliases.includes(settings.model))
    ?? (settings.model === "" && models.length === 1 ? models[0] : undefined);
  if (!selected || selected.owned_by !== "llamacpp" || typeof selected.id !== "string") return null;
  const url = new URL(providerRoot(settings) + "/props");
  for (const routed of models.length === 1 ? [false, true] : [true]) {
    if (routed) {
      url.searchParams.set("model", selected.id);
      url.searchParams.set("autoload", "false");
    }
    const props = await read(url.href, routed);
    if (!record(props) || !record(props.default_generation_settings)) continue;
    const contextWindow = positive(props.default_generation_settings.n_ctx);
    if (contextWindow !== null) return { contextWindow, slots: positive(props.total_slots) ?? 1 };
  }
  // A generic catalog limit must never supersede a measured slot size.
  return { contextWindow: llamaModelContext(selected), catalogWindow: positive(selected.context_length), slots: 1 };
}

/** A slow or unreachable model server must not prevent opening a story. */
export async function detectLlamaCapacity(settings: GenerationSettings, signal?: AbortSignal) {
  try {
    return await readLlamaCapacity(settings, signal, AbortSignal.timeout(1500));
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}
