import type {
  ModelCapabilitiesV2,
  ModelCapabilitiesV3,
  ModelDiscoveryResultV2,
  ModelConnectionV2,
  ModelScalarMetadataV2,
  SettingsDocumentV2,
  SettingsPresetV2,
  SettingsProtocolV2,
  SettingsView
} from "./settings-v2-types.js";
import type { SettingsDocumentV5 } from "./settings-v5-types.js";
import {
  isSubscriptionProtocolV2,
  subscriptionPresetForProtocolV2
} from "./settings-v2-types.js";
import type { GenerationSettings, Provider } from "./types.js";
import {
  defaultConnectionTimeouts,
  defaultModelCapabilities,
  defaultModelCapabilitiesV3,
  isOfficialAnthropicBaseUrl
} from "./settings-provider-defaults.js";
import { classifyHttpHost } from "./http-host-class.js";
import { storedCredentialSecretId } from "./settings-stored-credential.js";
import { resolveSettingsProfile } from "./settings-route.js";
import { withSupportedReasoningDisplays } from "./reasoning-display-capabilities.js";

/**
 * Apply the deliberately small Release A editor to the active default route.
 * IDs and advanced fields survive; the basic form changes only values it owns.
 */
export function applyBasicSettingsDraft<D extends SettingsDocumentV2 | SettingsDocumentV5>(
  document: D,
  draft: GenerationSettings,
  profileId: string = document.routing.default,
  retainContextWindowOverride = false
): D {
  return applyBasicSettingsDocumentDraft(
    document,
    draft,
    savedModelIdentity,
    profileId,
    retainContextWindowOverride
  );
}

/**
 * Apply an editable draft to a probe document.
 * A probe can use the model that the server loaded.
 */
export function applyBasicSettingsProbeDraft(
  document: SettingsDocumentV2 | SettingsDocumentV5,
  draft: GenerationSettings,
  profileId: string = document.routing.default,
  retainContextWindowOverride = false
): SettingsDocumentV2 | SettingsDocumentV5 {
  return applyBasicSettingsDocumentDraft(
    document,
    draft,
    probeModelIdentity,
    profileId,
    retainContextWindowOverride
  );
}

type ModelIdentity = {
  readonly remoteId: string;
  readonly name: string;
};

function applyBasicSettingsDocumentDraft<D extends SettingsDocumentV2 | SettingsDocumentV5>(
  document: D,
  draft: GenerationSettings,
  modelIdentityFor: (settings: GenerationSettings) => ModelIdentity,
  profileId: string,
  retainContextWindowOverride: boolean
): D {
  const route = resolveSettingsProfile(document as unknown as SettingsDocumentV2, profileId);
  const projected = basicSettingsFromDocument(document, profileId);
  const storedAuth = storedCredentialSecretId(route.connection.auth) !== null;
  const subscriptionProtocol = isSubscriptionProtocolV2(route.connection.protocol)
    ? route.connection.protocol
    : null;
  const normalizedProjection = normalizeBasicSettingsIdentity(
    projected,
    false,
    storedAuth,
    subscriptionProtocol !== null
  );
  const normalizedDraft = normalizeBasicSettingsIdentity(
    draft,
    true,
    storedAuth,
    subscriptionProtocol !== null
  );
  // The saved reducer validates identity even when an editable probe document
  // already contains the same incomplete value. The probe reducer deliberately
  // accepts a blank model so discovery can complete that draft.
  const requestedModelIdentity = modelIdentityFor(normalizedDraft);
  if (sameBasicSettings(normalizedProjection, normalizedDraft)
    && (!retainContextWindowOverride
      || route.model.overrides.contextWindow === normalizedDraft.contextWindow)) {
    return document;
  }

  const protocol = protocolFor(
    normalizedDraft.provider,
    route.connection,
    normalizedDraft
  );
  const protocolChanged = route.connection.protocol !== protocol;
  const baseUrlChanged = normalizedProjection.baseUrl !== normalizedDraft.baseUrl;
  const nextBaseUrl = !baseUrlChanged
    ? route.connection.baseUrl
    : normalizedDraft.provider === "dry-run"
      ? null
      : normalizedDraft.baseUrl;
  const connectionIdentityChanged =
    protocolChanged || baseUrlChanged;
  const modelIdentityChanged =
    connectionIdentityChanged || normalizedProjection.model !== normalizedDraft.model;
  const modelIdentity = modelIdentityChanged
    ? requestedModelIdentity
    : { remoteId: route.model.remoteId, name: route.model.name };
  const contextWindowChanged =
    normalizedProjection.contextWindow !== normalizedDraft.contextWindow;
  const connection = connectionFor(
    route.connection,
    projected,
    normalizedDraft,
    protocol,
    nextBaseUrl,
    connectionIdentityChanged
  );
  const model = modelIdentityChanged
    ? {
        ...route.model,
        ...modelIdentity,
        discovered: {},
        overrides: (contextWindowChanged || retainContextWindowOverride)
          && normalizedDraft.contextWindow !== null
          ? { contextWindow: normalizedDraft.contextWindow }
          : {},
        capabilities: capabilitiesForModelIdentityChange(
          document,
          normalizedDraft.provider,
          isSubscriptionProtocolV2(protocol)
        )
      }
    : {
        ...route.model,
        discovered: contextWindowChanged && normalizedDraft.contextWindow === null && connection.preset !== "llama-cpp"
          ? metadataWithoutContextWindow(route.model.discovered)
          : route.model.discovered,
        overrides: contextWindowChanged || retainContextWindowOverride
          ? overridesWithContextWindow(route.model.overrides, normalizedDraft.contextWindow)
          : route.model.overrides
      };

  // A protocol change can drop `splitThinkTags`, which lowers what this
  // route can return, so a display the writer chose while it was on has to
  // come off with it. Otherwise this writes a document `parseProfiles`
  // refuses, from a row the new provider does not show.
  return withSupportedReasoningDisplays({
    ...document,
    connections: {
      ...document.connections,
      [route.model.connectionId]: connection
    },
    models: {
      ...document.models,
      [route.profile.modelId]: model
    },
    profiles: {
      ...document.profiles,
      [route.profileId]: {
        ...route.profile,
        temperature: normalizedDraft.temperature,
        maxOutputTokens: normalizedDraft.maxTokens
      }
    },
    writing: {
      ...document.writing,
      defaultAuthorBrief: normalizedDraft.systemPrompt
    }
  }) as D;
}

/** Persist metadata from the latest explicit discovery separately from a
 * user's manual limit override. The frozen v2 document stores scalar evidence;
 * source and observation time remain in the bounded discovery response shown
 * by the editor. */
export function applyBasicModelDiscovery(
  document: SettingsDocumentV2,
  discovery: ModelDiscoveryResultV2 | null,
  visibleContextWindow: number | null,
  profileId: string = document.routing.default,
  retainVisibleContextWindowOverride = false
): SettingsDocumentV2 {
  if (discovery === null) return document;
  const route = resolveSettingsProfile(document, profileId);
  const found = discovery.models.find(
    (candidate) => candidate.remoteId === route.model.remoteId
  );
  if (found === undefined) return document;
  // A fresh llama.cpp probe can differ from an older catalog. Only a
  // number the writer actually typed can become a manual override.
  const llama = route.connection.preset === "llama-cpp";
  const automaticLlama = llama && !retainVisibleContextWindowOverride;
  const detected = llama
    ? (automaticLlama ? visibleContextWindow : null) ?? route.model.discovered.contextWindow ?? found.contextWindow
    : found.contextWindow;
  const discovered: ModelScalarMetadataV2 = {
    ...(detected === null ? {} : {
      contextWindow: detected
    }),
    ...(found.maxOutputTokens === null ? {} : {
      maxOutputTokens: found.maxOutputTokens
    })
  };
  const overrides = { ...route.model.overrides };
  if (
    automaticLlama || visibleContextWindow === null
    || (!retainVisibleContextWindowOverride
      && visibleContextWindow === found.contextWindow)
  ) {
    delete overrides.contextWindow;
  } else {
    overrides.contextWindow = visibleContextWindow;
  }
  return {
    ...document,
    models: {
      ...document.models,
      [route.profile.modelId]: {
        ...route.model,
        discovered,
        overrides
      }
    }
  };
}

/** Schema 3's whole-record capability reset for a changed model identity:
 *  the successor-schema counterpart to the `capabilities:
 *  defaultModelCapabilities(normalizedDraft.provider)` replacement above.
 *  `applyBasicSettingsDocumentDraft` above stays on schema 2 (release N
 *  keeps writing schema 2), so nothing calls this yet; it exists so the
 *  reset rule for schema 3 is correct and tested before a later slice wires
 *  a schema-3 draft path through here. */
export function defaultModelCapabilitiesForModelChangeV3(provider: Provider): ModelCapabilitiesV3 {
  return defaultModelCapabilitiesV3(provider);
}

function capabilitiesForModelIdentityChange(
  document: SettingsDocumentV2 | SettingsDocumentV5,
  provider: Provider,
  subscription: boolean
): ModelCapabilitiesV2 | ModelCapabilitiesV3 {
  const capabilities = document.schemaVersion >= 3
    ? defaultModelCapabilitiesV3(provider)
    : defaultModelCapabilities(provider);
  return subscription
    ? { ...capabilities, reasoningEffort: "supported" as const }
    : capabilities;
}

export function settingsDocumentSupportsBasicEditor(document: SettingsDocumentV2): boolean {
  try {
    resolveSettingsProfile(document, document.routing.default);
    return true;
  } catch {
    return false;
  }
}

/** Project the active default route back into the legacy/basic editor shape. */
export function basicSettingsFromDocument(
  document: SettingsDocumentV2 | SettingsDocumentV5,
  profileId: string = document.routing.default
): GenerationSettings {
  const route = resolveSettingsProfile(document as unknown as SettingsDocumentV2, profileId);
  const provider: Provider = route.connection.protocol === "dry-run"
    ? "dry-run"
    : route.connection.protocol === "anthropic-messages"
      || route.connection.protocol === "anthropic-subscription-messages"
      ? "anthropic"
      : route.connection.protocol === "text-completions"
        ? "text-completion"
      : "openai-compatible";
  const auth = route.connection.auth;
  return {
    provider,
    baseUrl: route.connection.baseUrl ?? "",
    model: provider === "dry-run" && route.model.remoteId === "dry-run"
      ? ""
      : route.model.remoteId,
    apiKeyEnv: auth.type === "bearer-env" || auth.type === "header-env"
      ? auth.env
      : null,
    ...(route.connection.allowInsecureHttp === true
      ? { allowInsecureHttp: true }
      : {}),
    temperature: route.profile.temperature,
    maxTokens: route.profile.maxOutputTokens,
    systemPrompt: document.writing.defaultAuthorBrief,
    contextWindow: route.model.overrides.contextWindow
      ?? route.model.discovered.contextWindow
      ?? null
  };
}

/** Editable views present their persisted document (active or staged) while
 * runtime callers remain pinned to `effective`; legacy views have no document. */
export function basicSettingsForDisplay(
  view: SettingsView,
  profileId?: string
): GenerationSettings {
  return view.editable
    ? basicSettingsFromDocument(view.document, profileId)
    : view.effective;
}

function connectionFor(
  current: ModelConnectionV2,
  projected: GenerationSettings,
  draft: GenerationSettings,
  protocol: SettingsProtocolV2,
  baseUrl: string | null,
  identityChanged: boolean
): ModelConnectionV2 {
  const protocolChanged = current.protocol !== protocol;
  if (!identityChanged) {
    return projected.apiKeyEnv === draft.apiKeyEnv
        && projected.allowInsecureHttp === draft.allowInsecureHttp
      ? current
      : connectionWithBasicPolicy(current, draft, authFor(draft, current.auth));
  }

  if (draft.provider === "dry-run") {
    const {
      allowInsecureHttp: _allowInsecureHttp,
      textPromptFormat: _textPromptFormat,
      splitThinkTags: _splitThinkTags,
      ...portable
    } = current;
    return {
      ...portable,
      name: "Dry Run",
      preset: "dry-run",
      protocol,
      baseUrl: null,
      auth: { type: "none" },
      headers: [],
      timeouts: protocolChanged ? defaultConnectionTimeouts(draft.provider) : current.timeouts
    };
  }

  if (isSubscriptionProtocolV2(protocol)) {
    const {
      allowInsecureHttp: _allowInsecureHttp,
      textPromptFormat: _textPromptFormat,
      splitThinkTags: _splitThinkTags,
      ...portable
    } = current;
    const preset = subscriptionPresetForProtocolV2(protocol);
    return {
      ...portable,
      name: subscriptionConnectionName(preset),
      preset,
      protocol,
      baseUrl: null,
      auth: { type: "none" },
      headers: [],
      timeouts: protocolChanged ? defaultConnectionTimeouts(draft.provider) : current.timeouts
    };
  }

  if (baseUrl === null) throw new Error("Network settings require a base URL");
  const inferredPreset = basicSettingsPresetFor(draft.provider, baseUrl);
  const preset = basicSettingsPresetAfterIdentityChange(
    current.preset,
    protocol,
    protocolChanged,
    inferredPreset
  );
  const plaintext = new URL(baseUrl).protocol === "http:";
  const originChanged = current.baseUrl === null
    || new URL(current.baseUrl).origin !== new URL(baseUrl).origin;
  const {
    allowInsecureHttp: _allowInsecureHttp,
    textPromptFormat: currentTextPromptFormat,
    splitThinkTags: currentSplitThinkTags,
    ...portable
  } = current;
  return {
    ...portable,
    name: basicSettingsConnectionName(preset),
    preset,
    protocol,
    baseUrl,
    auth: authFor(draft, current.auth),
    headers: protocolChanged || plaintext || originChanged ? [] : current.headers,
    timeouts: protocolChanged ? defaultConnectionTimeouts(draft.provider) : current.timeouts,
    ...(protocol === "text-completions"
      ? {
          textPromptFormat: protocolChanged
            || (currentTextPromptFormat === "server-template" && preset !== "llama-cpp")
            ? "raw" as const
            : currentTextPromptFormat ?? "raw" as const
        }
      : {}),
    // Only a text protocol accepts the split, and a protocol change resets it
    // the same way it resets the prompt format. Carrying it onto a chat route
    // would write a document `parseConnections` refuses, from a row the new
    // provider does not even show.
    ...(protocol === "text-completions" && !protocolChanged && currentSplitThinkTags === true
      ? { splitThinkTags: true as const }
      : {}),
    ...(draft.allowInsecureHttp === true ? { allowInsecureHttp: true as const } : {})
  };
}

/** The local-server presets that the provider picker names. A connection
 * keeps one of these when its URL changes, because a server can listen on any
 * port: llama-server on 8081 is still llama.cpp. */
const NATIVE_PRESETS: Readonly<Partial<Record<SettingsProtocolV2, readonly SettingsPresetV2[]>>> = {
  "openai-chat-completions": ["lm-studio", "ollama", "llama-cpp", "koboldcpp"],
  "text-completions": ["llama-cpp", "koboldcpp"]
};

/** Keep a native local-server preset when only the URL changes. A generic
 * route still follows its URL, for example between custom and OpenAI. The
 * provider picker sets the preset explicitly (`settingsTextDraftWithPreset`),
 * so a change to a generic choice clears a native preset. */
export function basicSettingsPresetAfterIdentityChange(
  currentPreset: SettingsPresetV2,
  protocol: SettingsProtocolV2,
  protocolChanged: boolean,
  inferredPreset: SettingsPresetV2
): SettingsPresetV2 {
  const preserveNativePreset = !protocolChanged
    && NATIVE_PRESETS[protocol]?.includes(currentPreset) === true;
  return preserveNativePreset ? currentPreset : inferredPreset;
}

function authFor(
  draft: GenerationSettings,
  current: ModelConnectionV2["auth"]
): ModelConnectionV2["auth"] {
  if (draft.provider === "dry-run") return { type: "none" };
  if (draft.apiKeyEnv === null) {
    if (current.type !== "bearer-stored" && current.type !== "header-stored") {
      return { type: "none" };
    }
    return draft.provider === "anthropic"
      ? {
          type: "header-stored",
          name: "x-api-key",
          secretId: current.secretId
        }
      : { type: "bearer-stored", secretId: current.secretId };
  }
  return draft.provider === "anthropic"
    ? { type: "header-env", name: "x-api-key", env: draft.apiKeyEnv }
    : { type: "bearer-env", env: draft.apiKeyEnv };
}

function overridesWithContextWindow(
  current: ModelScalarMetadataV2,
  contextWindow: number | null
): ModelScalarMetadataV2 {
  const overrides = { ...current };
  if (contextWindow === null) delete overrides.contextWindow;
  else overrides.contextWindow = contextWindow;
  return overrides;
}

function metadataWithoutContextWindow(current: ModelScalarMetadataV2): ModelScalarMetadataV2 {
  const metadata = { ...current };
  delete metadata.contextWindow;
  return metadata;
}

function sameBasicSettings(left: GenerationSettings, right: GenerationSettings): boolean {
  return left.provider === right.provider
    && left.baseUrl === right.baseUrl
    && left.model === right.model
    && left.apiKeyEnv === right.apiKeyEnv
    && left.allowInsecureHttp === right.allowInsecureHttp
    && left.temperature === right.temperature
    && left.maxTokens === right.maxTokens
    && left.systemPrompt === right.systemPrompt
    && left.contextWindow === right.contextWindow;
}

function protocolFor(
  provider: Provider,
  current: ModelConnectionV2 | undefined = undefined,
  draft: GenerationSettings | undefined = undefined
): SettingsProtocolV2 {
  if (
    current !== undefined
    && draft !== undefined
    && isSubscriptionProtocolV2(current.protocol)
    && ((current.protocol === "openai-codex-responses" && provider === "openai-compatible")
      || (current.protocol === "anthropic-subscription-messages" && provider === "anthropic"))
    && draft.baseUrl.trim() === ""
    && draft.apiKeyEnv === null
  ) {
    return current.protocol;
  }
  if (provider === "dry-run") return "dry-run";
  if (provider === "anthropic") return "anthropic-messages";
  if (provider === "text-completion") return "text-completions";
  return "openai-chat-completions";
}

export function basicSettingsPresetFor(
  provider: Provider,
  baseUrl: string
): SettingsPresetV2 {
  if (provider === "anthropic") {
    return isOfficialAnthropicBaseUrl(baseUrl) ? "anthropic" : "custom";
  }
  const parsed = new URL(baseUrl);
  const hostname = parsed.hostname.toLowerCase();
  if (provider === "text-completion") {
    if (hostname === "api.openai.com") return "openai";
    return "custom";
  }
  if (hostname === "api.openai.com") return "openai";
  if (hostname === "openrouter.ai") return "openrouter";
  const loopback = classifyHttpHost(baseUrl) === "loopback";
  if (loopback && parsed.port === "1234") return "lm-studio";
  if (loopback && parsed.port === "11434") return "ollama";
  if (loopback && parsed.port === "8080") return "llama-cpp";
  if (loopback && parsed.port === "5001") return "koboldcpp";
  return "custom";
}

export function basicSettingsConnectionName(preset: SettingsPresetV2): string {
  if (preset === "openai") return "OpenAI";
  if (preset === "openrouter") return "OpenRouter";
  if (preset === "anthropic") return "Anthropic";
  if (preset === "lm-studio") return "LM Studio";
  if (preset === "ollama") return "Ollama";
  if (preset === "llama-cpp") return "llama.cpp";
  if (preset === "koboldcpp") return "KoboldCpp";
  if (preset === "chatgpt-plan") return "ChatGPT plan";
  if (preset === "claude-plan") return "Claude plan";
  return "Custom";
}

export function subscriptionConnectionName(
  preset: "chatgpt-plan" | "claude-plan"
): string {
  return preset === "chatgpt-plan" ? "ChatGPT plan" : "Claude plan";
}

function requireBasicBaseUrl(
  value: string,
  apiKeyEnv: string | null,
  allowInsecureHttp: boolean,
  hasStoredCredential: boolean
): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Base URL must be a valid URL");
  }
  if (parsed.username.length > 0 || parsed.password.length > 0
    || parsed.href.includes("?") || parsed.href.includes("#")) {
    throw new Error("Base URL cannot contain credentials, a query, or a fragment");
  }
  if (parsed.protocol === "https:") return trimmed;
  if (parsed.protocol === "http:") {
    if (apiKeyEnv !== null || hasStoredCredential) {
      throw new Error("Plain HTTP connections cannot carry an API key");
    }
    const hostClass = classifyHttpHost(trimmed);
    if (hostClass === "loopback") return trimmed;
    if (
      allowInsecureHttp
      && (hostClass === "private-literal" || hostClass === "lan-hostname")
    ) return trimmed;
  }
  throw new Error(
    "Basic settings require HTTPS, except for keyless localhost or opted-in LAN HTTP"
  );
}

function normalizeBasicSettingsIdentity(
  settings: GenerationSettings,
  requireHostedHttps: boolean,
  hasStoredCredential: boolean,
  allowSubscriptionIdentity = false
): GenerationSettings {
  const model = settings.model.trim();
  const subscriptionIdentity = allowSubscriptionIdentity
    && (settings.provider === "openai-compatible" || settings.provider === "anthropic")
    && settings.baseUrl.trim() === ""
    && settings.apiKeyEnv === null;
  const baseUrl = settings.provider === "dry-run" || subscriptionIdentity
    ? ""
    : requireHostedHttps
      ? requireBasicBaseUrl(
          settings.baseUrl,
          settings.apiKeyEnv,
          settings.allowInsecureHttp === true,
          hasStoredCredential
        )
      : settings.baseUrl.trim().replace(/\/+$/, "");
  const allowInsecureHttp = settings.provider !== "dry-run"
    && settings.allowInsecureHttp === true
    && isOptedInPlaintextHttp(baseUrl);
  return {
    ...settings,
    apiKeyEnv: settings.provider === "dry-run" ? null : settings.apiKeyEnv,
    baseUrl,
    model: settings.provider === "dry-run" && model === "dry-run" ? "" : model,
    allowInsecureHttp
  };
}

function connectionWithBasicPolicy(
  current: ModelConnectionV2,
  draft: GenerationSettings,
  auth: ModelConnectionV2["auth"]
): ModelConnectionV2 {
  if (isSubscriptionProtocolV2(current.protocol)) {
    const {
      allowInsecureHttp: _allowInsecureHttp,
      textPromptFormat: _textPromptFormat,
      splitThinkTags: _splitThinkTags,
      ...portable
    } = current;
    return {
      ...portable,
      name: subscriptionConnectionName(subscriptionPresetForProtocolV2(current.protocol)),
      preset: subscriptionPresetForProtocolV2(current.protocol),
      baseUrl: null,
      auth: { type: "none" },
      headers: []
    };
  }
  const { allowInsecureHttp: _allowInsecureHttp, ...portable } = current;
  return {
    ...portable,
    auth,
    ...(draft.allowInsecureHttp === true ? { allowInsecureHttp: true as const } : {})
  };
}

/** Plaintext endpoints the opt-in can authorize. Loopback is included because
 * a target without the account-ownership proof reaches it the same way a LAN
 * address is reached, and stripping the flag here would silently undo the
 * setting the writer just made. */
function isOptedInPlaintextHttp(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    const hostClass = classifyHttpHost(parsed.href);
    return parsed.protocol === "http:"
      && (hostClass === "private-literal"
        || hostClass === "lan-hostname"
        || hostClass === "loopback");
  } catch {
    return false;
  }
}

function remoteIdFor(settings: GenerationSettings): string {
  if (settings.provider === "dry-run") return settings.model.trim() || "dry-run";
  const remoteId = settings.model.trim();
  if (remoteId.length === 0) throw new Error("Model name cannot be empty");
  return remoteId;
}

function modelNameFor(settings: GenerationSettings): string {
  return settings.provider === "dry-run" ? "Dry Run" : settings.model.trim();
}

function savedModelIdentity(settings: GenerationSettings): ModelIdentity {
  return {
    remoteId: remoteIdFor(settings),
    name: modelNameFor(settings)
  };
}

function probeModelIdentity(settings: GenerationSettings): ModelIdentity {
  if (settings.provider === "dry-run") return savedModelIdentity(settings);
  const remoteId = settings.model.trim();
  if (settings.baseUrl.trim().length === 0) {
    return {
      remoteId,
      name: settings.provider === "anthropic" ? "Claude plan" : "ChatGPT plan"
    };
  }
  return {
    remoteId,
    name: remoteId.length > 0
      ? remoteId
      : basicSettingsConnectionName(
          basicSettingsPresetFor(settings.provider, settings.baseUrl)
        )
  };
}
