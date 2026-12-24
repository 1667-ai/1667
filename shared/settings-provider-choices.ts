import type {
  GenerationSettings,
  Provider
} from "./types.js";
import { isOfficialOpenAiBaseUrl } from "./settings-provider-defaults.js";
import type { SettingsPresetV2 } from "./settings-v2-types.js";

export type SettingsProviderChoiceId =
  | Provider
  | "openai"
  | "lm-studio"
  | "ollama"
  | "llama-cpp"
  | "koboldcpp"
  | "llama-cpp-text"
  | "koboldcpp-text"
  | "chatgpt-plan"
  | "claude-plan";

export interface SettingsProviderChoice {
  readonly id: SettingsProviderChoiceId;
  readonly label: string;
  readonly provider: Provider;
  readonly defaults: Pick<
    GenerationSettings,
    "baseUrl" | "model" | "apiKeyEnv" | "contextWindow"
  >;
}

export const SETTINGS_PROVIDER_CHOICES: readonly SettingsProviderChoice[] = [
  {
    id: "dry-run",
    label: "dry-run",
    provider: "dry-run",
    defaults: {
      baseUrl: "",
      model: "",
      apiKeyEnv: null,
      contextWindow: 32_768
    }
  },
  {
    id: "openai",
    label: "OpenAI",
    provider: "openai-compatible",
    defaults: {
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5.2",
      apiKeyEnv: "OPENAI_API_KEY",
      contextWindow: null
    }
  },
  {
    id: "openai-compatible",
    label: "OpenAI-compatible",
    provider: "openai-compatible",
    defaults: {
      baseUrl: "",
      model: "",
      apiKeyEnv: null,
      contextWindow: null
    }
  },
  {
    id: "lm-studio",
    label: "LM Studio",
    provider: "openai-compatible",
    defaults: {
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "",
      apiKeyEnv: null,
      contextWindow: null
    }
  },
  {
    id: "ollama",
    label: "Ollama",
    provider: "openai-compatible",
    defaults: {
      baseUrl: "http://127.0.0.1:11434/v1",
      // Ollama lists only the models that the writer downloaded, so no name
      // is safe to seed here.
      model: "",
      apiKeyEnv: null,
      contextWindow: null
    }
  },
  {
    id: "llama-cpp",
    label: "llama.cpp",
    provider: "openai-compatible",
    defaults: {
      baseUrl: "http://127.0.0.1:8080/v1",
      model: "",
      apiKeyEnv: null,
      contextWindow: null
    }
  },
  {
    id: "koboldcpp",
    label: "KoboldCpp",
    provider: "openai-compatible",
    defaults: {
      baseUrl: "http://127.0.0.1:5001/v1",
      // KoboldCpp serves the model that the user loaded, and reports its
      // name. Seed no model ID. The old placeholder matched nothing in
      // `/models`, so `c` reported the model as missing.
      model: "",
      apiKeyEnv: null,
      contextWindow: null
    }
  },
  {
    id: "anthropic",
    label: "Anthropic",
    provider: "anthropic",
    defaults: {
      baseUrl: "https://api.anthropic.com",
      model: "",
      apiKeyEnv: "ANTHROPIC_API_KEY",
      contextWindow: null
    }
  },
  {
    id: "text-completion",
    label: "OpenAI-compatible text",
    provider: "text-completion",
    defaults: {
      baseUrl: "",
      model: "",
      apiKeyEnv: null,
      contextWindow: null
    }
  },
  {
    id: "llama-cpp-text",
    label: "llama.cpp text",
    provider: "text-completion",
    defaults: {
      baseUrl: "http://127.0.0.1:8080/v1",
      model: "",
      apiKeyEnv: null,
      contextWindow: null
    }
  },
  {
    id: "koboldcpp-text",
    label: "KoboldCpp text",
    provider: "text-completion",
    defaults: {
      baseUrl: "http://127.0.0.1:5001/v1",
      model: "",
      apiKeyEnv: null,
      contextWindow: null
    }
  },
  {
    id: "chatgpt-plan",
    label: "ChatGPT plan",
    provider: "openai-compatible",
    defaults: {
      baseUrl: "",
      model: "gpt-5.5",
      apiKeyEnv: null,
      contextWindow: 272_000
    }
  },
  {
    id: "claude-plan",
    label: "Claude plan",
    provider: "anthropic",
    defaults: {
      baseUrl: "",
      model: "claude-sonnet-4-6",
      apiKeyEnv: null,
      contextWindow: 1_000_000
    }
  }
];

/** The preset that a provider choice names. Null means that the preset
 * follows the URL. */
export function settingsProviderChoicePreset(
  choice: SettingsProviderChoice
): "custom" | "lm-studio" | "ollama" | "llama-cpp" | "koboldcpp" | null {
  switch (choice.id) {
    case "lm-studio": return "lm-studio";
    case "ollama": return "ollama";
    case "llama-cpp":
    case "llama-cpp-text": return "llama-cpp";
    case "koboldcpp":
    case "koboldcpp-text": return "koboldcpp";
    case "text-completion": return "custom";
    default: return null;
  }
}

export function settingsProviderChoice(
  settings: GenerationSettings,
  textPreset?: SettingsPresetV2
): SettingsProviderChoice {
  if (textPreset === "chatgpt-plan" || textPreset === "claude-plan") {
    return SETTINGS_PROVIDER_CHOICES.find((choice) => choice.id === textPreset)!;
  }
  if (settings.provider === "text-completion") {
    const id = textPreset === "llama-cpp" ? "llama-cpp-text"
      : textPreset === "koboldcpp" ? "koboldcpp-text"
        : "text-completion";
    return SETTINGS_PROVIDER_CHOICES.find((choice) => choice.id === id)!;
  }
  if (settings.provider !== "openai-compatible") {
    return SETTINGS_PROVIDER_CHOICES.find(
      (choice) => choice.id === settings.provider
    )!;
  }
  // A stored local-server preset names its choice on any port. The port
  // guess below applies only when no such preset is stored.
  if (
    textPreset === "lm-studio" || textPreset === "ollama"
    || textPreset === "llama-cpp" || textPreset === "koboldcpp"
  ) {
    return SETTINGS_PROVIDER_CHOICES.find((choice) => choice.id === textPreset)!;
  }
  if (isOfficialOpenAiBaseUrl(settings.baseUrl)) {
    return SETTINGS_PROVIDER_CHOICES.find((choice) => choice.id === "openai")!;
  }
  const port = loopbackPort(settings.baseUrl);
  const localId = port === "1234" ? "lm-studio"
    : port === "11434" ? "ollama"
      : port === "8080" ? "llama-cpp"
        : port === "5001" ? "koboldcpp"
          : null;
  return SETTINGS_PROVIDER_CHOICES.find(
    (choice) => choice.id === (localId ?? "openai-compatible")
  )!;
}

export function nextSettingsProviderChoice(
  settings: GenerationSettings,
  step: -1 | 1,
  textPreset?: SettingsPresetV2
): SettingsProviderChoice {
  const current = settingsProviderChoice(settings, textPreset);
  const count = SETTINGS_PROVIDER_CHOICES.length;
  const index = SETTINGS_PROVIDER_CHOICES.indexOf(current);
  return SETTINGS_PROVIDER_CHOICES[(index + step + count) % count]!;
}

function loopbackPort(value: string): string | null {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    return hostname === "localhost"
      || hostname === "::1"
      || hostname === "[::1]"
      || /^127(?:\.[0-9]{1,3}){3}$/u.test(hostname)
      ? url.port
      : null;
  } catch {
    return null;
  }
}
