import { canonicalJson } from "../server/canonical-json.js";
import { SAMPLING_LOGIT_BIAS_POLICY } from "../shared/sampling-validation-policy.js";
import { MAX_ALTERNATIVE_TOKENS } from "../shared/token-probabilities.js";
import {
  formatSettingsDocumentV2,
  formatSettingsStateV2
} from "../server/settings-v2-codec.js";
import {
  applyEffectiveGenerationSettings,
  convertGenerationSettingsV1
} from "../server/settings-v2-conversion.js";
import {
  INITIAL_SETTINGS_DOCUMENT_V2,
  INITIAL_SETTINGS_DOCUMENT_V2_TEXT,
  INITIAL_SETTINGS_STATE_V2,
  INITIAL_SETTINGS_STATE_V2_TEXT
} from "../server/settings-v2-default.js";
import {
  reduceSettingsStateV2
} from "../server/settings-v2-reducer.js";
import {
  legacyShapedSamplingDocumentText,
  withContinuationPromptOptimization,
  withDefaultModelId,
  withKnownTokenizerModel,
  withRawContinuationPromptOptimization,
  withRawReasoning,
  withRawSampling,
  withReasoning,
  withReasoningCapability,
  withSampling,
  withTokenProbabilities
} from "./settings-v2-corpus-profile-fixtures.js";
import { settingsV2CorpusV3 } from "./settings-v2-schema-corpus-v3.js";
import type { GenerationSettings } from "../shared/types.js";
import {
  EMPTY_SAMPLING_V2,
  type SettingsDocumentV2,
  type SettingsStateV2
} from "../shared/settings-v2-types.js";

export interface SettingsV2CorpusCase {
  readonly name: string;
  readonly kind: "document" | "state";
  readonly valid: boolean;
  readonly schemaValid: boolean;
  readonly text: string;
}

const MUTATION = `m1.1767225600000.${"d".repeat(32)}`;
const POINTER = { receiptKind: "user", mutationId: MUTATION, phase: "prepared" } as const;

export function settingsV2Corpus(): SettingsV2CorpusCase[] {
  const openAi = openAiSettings();
  const anthropic = { ...openAi, provider: "anthropic" as const, baseUrl: "https://api.anthropic.com" };
  const local = {
    ...openAi,
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "local-model",
    apiKeyEnv: null
  };
  const convertedOpenAi = convertGenerationSettingsV1(openAi);
  const convertedAnthropic = convertGenerationSettingsV1(anthropic);
  const convertedLocal = convertGenerationSettingsV1(local);
  // phraseBias/bannedStrings only validate as available for a model on the
  // closed tokenizer allow-list (shared/sampling-capabilities.ts); every
  // other corpus case keeps the plain "test-model" placeholder.
  //
  // topK/minP/repeatPenalty and the new DRY/XTC/temperature-shaping knobs are
  // llama.cpp/KoboldCpp extensions the "openai" preset does not document, so
  // this fixture's connection preset leaves them null; the schema still needs
  // every key present (and its null branch exercised). llama.cpp/KoboldCpp
  // preset coverage of real configured values lives in
  // test/sampling-e2e.test.ts and test/sampling-capabilities.test.ts.
  const sampledOpenAi = withSampling(withKnownTokenizerModel(convertedOpenAi), {
    topP: 0.9,
    topK: null,
    minP: null,
    frequencyPenalty: 0.2,
    presencePenalty: -0.1,
    repeatPenalty: null,
    seed: 7,
    dryMultiplier: null,
    dryBase: null,
    dryRange: null,
    xtcThreshold: null,
    xtcProbability: null,
    dynatempRange: null,
    mirostat: null,
    mirostatTau: null,
    mirostatEta: null,
    stop: ["END", "DONE"],
    logitBias: { "15043": 1 },
    // Single words, chosen so every one of the four surface variants
    // (typed, leading-space, capitalized, leading-space-capitalized)
    // resolves to exactly one o200k_base token — a phrase that needs more
    // than one token in any variant is rejected at resolution, and this
    // fixture exercises the accepted path, not the rejected one.
    bannedStrings: ["spam"],
    phraseBias: [{ phrase: "wolf", weight: 4 }],
    dryBreakers: []
  });
  const emptySampling = withSampling(sampledOpenAi, EMPTY_SAMPLING_V2);
  const legacySamplingText = legacyShapedSamplingDocumentText(sampledOpenAi);
  // Absent by default, same as `sampling` above: a document with no
  // tokenProbabilities key still has to parse identically to one written
  // before the field existed, which "converted-openai" already covers.
  const tokenProbabilitiesOpenAi = withTokenProbabilities(sampledOpenAi, 8);
  const continuationPromptOptimizedOpenAi = withContinuationPromptOptimization(
    convertedOpenAi,
    "late-cache-stable"
  );
  const reasoningOpenAi = withReasoning(withReasoningCapability(convertedOpenAi), "open", true);
  const candidate = applyEffectiveGenerationSettings(INITIAL_SETTINGS_DOCUMENT_V2, openAi);
  const staged = reduceSettingsStateV2(INITIAL_SETTINGS_STATE_V2, {
    kind: "save-document",
    document: candidate,
    lastTransaction: POINTER
  });
  const validating = reduceSettingsStateV2(staged, { kind: "begin-validation", transactionId: MUTATION });
  const prepared = reduceSettingsStateV2(validating, { kind: "prepare" });
  const promoted = reduceSettingsStateV2(prepared, { kind: "promote" });
  const committed = reduceSettingsStateV2(promoted, { kind: "commit" });
  const rollingBack = reduceSettingsStateV2(promoted, { kind: "begin-rollback" });
  const cleanCommitted = reduceSettingsStateV2(committed, { kind: "finish-commit" });
  const cleanRolledBack = reduceSettingsStateV2(rollingBack, {
    kind: "finish-rollback",
    errorCode: "readiness_failed"
  });
  const badRoute = {
    ...INITIAL_SETTINGS_DOCUMENT_V2,
    routing: { default: "missing" }
  };
  const unresolvedConstructorModel = withDefaultModelId("constructor", INITIAL_SETTINGS_DOCUMENT_V2);
  const unresolvedToStringModel = withDefaultModelId("toString", INITIAL_SETTINGS_DOCUMENT_V2);
  const networkConnection = convertedOpenAi.connections["migrated:connection"]!;
  const chatgptPlan = subscriptionPlanDocument(
    convertedOpenAi,
    "chatgpt-plan",
    "openai-codex-responses"
  );
  const claudePlan = subscriptionPlanDocument(
    convertedAnthropic,
    "claude-plan",
    "anthropic-subscription-messages"
  );
  const storedBearer = {
    ...convertedOpenAi,
    connections: {
      ...convertedOpenAi.connections,
      "migrated:connection": {
        ...networkConnection,
        auth: { type: "bearer-stored", secretId: "migrated:connection" }
      }
    }
  } satisfies SettingsDocumentV2;
  const storedHeader = {
    ...convertedOpenAi,
    connections: {
      ...convertedOpenAi.connections,
      "migrated:connection": {
        ...networkConnection,
        auth: {
          type: "header-stored",
          name: "x-api-key",
          secretId: "migrated:connection:x-api-key"
        }
      }
    }
  } satisfies SettingsDocumentV2;
  const reservedCredential = {
    ...convertedOpenAi,
    connections: {
      ...convertedOpenAi.connections,
      "migrated:connection": {
        ...networkConnection,
        auth: { type: "bearer-env", env: "PATH" }
      }
    }
  };
  const publicHttp = {
    ...convertedOpenAi,
    connections: {
      ...convertedOpenAi.connections,
      "migrated:connection": { ...networkConnection, baseUrl: "http://example.com", auth: { type: "none" as const } }
    }
  };
  const badRole = {
    ...staged,
    activeRevision: staged.pendingRevision
  };
  const badHash = {
    ...validating,
    activation: { ...validating.activation!, oldHash: "a".repeat(64) }
  };
  const newerProtocol = {
    ...convertedOpenAi,
    connections: {
      ...convertedOpenAi.connections,
      "migrated:connection": { ...networkConnection, protocol: "openai-responses" }
    }
  };
  return [
    validText("initial-document", "document", INITIAL_SETTINGS_DOCUMENT_V2_TEXT),
    validText("initial-state", "state", INITIAL_SETTINGS_STATE_V2_TEXT),
    valid("converted-openai", "document", convertedOpenAi),
    valid("document-with-sampling", "document", sampledOpenAi),
    validText("document-empty-sampling", "document", canonicalJson(emptySampling)),
    validText("document-sampling-legacy-fields-absent", "document", legacySamplingText),
    valid("document-with-token-probabilities", "document", tokenProbabilitiesOpenAi),
    valid(
      "document-with-continuation-prompt-optimization",
      "document",
      continuationPromptOptimizedOpenAi
    ),
    valid("document-with-reasoning", "document", reasoningOpenAi),
    valid("converted-anthropic", "document", convertedAnthropic),
    valid("converted-loopback", "document", convertedLocal),
    valid("converted-chatgpt-plan", "document", chatgptPlan),
    valid("converted-claude-plan", "document", claudePlan),
    valid("stored-bearer", "document", storedBearer),
    valid("stored-header", "document", storedHeader),
    valid("staged", "state", staged),
    valid("validating", "state", validating),
    valid("prepared", "state", prepared),
    valid("promoted", "state", promoted),
    valid("rolling-back", "state", rollingBack),
    valid("committed", "state", committed),
    valid("clean-committed", "state", cleanCommitted),
    valid("clean-rolled-back", "state", cleanRolledBack),
    invalidText(
      "document-noncanonical-order",
      "document",
      JSON.stringify(INITIAL_SETTINGS_DOCUMENT_V2),
      true
    ),
    invalidText(
      "document-duplicate-root-key",
      "document",
      INITIAL_SETTINGS_DOCUMENT_V2_TEXT.replace("{", '{"schemaVersion":2,'),
      true
    ),
    invalid("document-unknown-root-key", "document", {
      ...INITIAL_SETTINGS_DOCUMENT_V2,
      surprise: true
    }, false),
    invalid("document-newer-reserved-protocol", "document", newerProtocol, false),
    invalid("document-chatgpt-plan-with-url", "document", {
      ...chatgptPlan,
      connections: {
        ...chatgptPlan.connections,
        "migrated:connection": {
          ...chatgptPlan.connections["migrated:connection"]!,
          baseUrl: "https://example.com"
        }
      }
    }, false),
    invalid("document-chatgpt-plan-with-claude-protocol", "document", {
      ...chatgptPlan,
      connections: {
        ...chatgptPlan.connections,
        "migrated:connection": {
          ...chatgptPlan.connections["migrated:connection"]!,
          protocol: "anthropic-subscription-messages"
        }
      }
    }, false),
    invalid("document-claude-plan-with-header", "document", {
      ...claudePlan,
      connections: {
        ...claudePlan.connections,
        "migrated:connection": {
          ...claudePlan.connections["migrated:connection"]!,
          headers: [{ name: "x-test", value: "bad" }]
        }
      }
    }, false),
    invalid("document-unresolved-default-route", "document", badRoute, true),
    invalid("document-unresolved-constructor-model", "document", unresolvedConstructorModel, true),
    invalid("document-unresolved-to-string-model", "document", unresolvedToStringModel, true),
    invalid("document-reserved-credential", "document", reservedCredential, true),
    valid("document-public-plain-http", "document", publicHttp),
    invalid("document-invalid-stored-secret-id", "document", {
      ...storedBearer,
      connections: {
        ...storedBearer.connections,
        "migrated:connection": {
          ...storedBearer.connections["migrated:connection"]!,
          auth: { type: "bearer-stored", secretId: "not/portable" }
        }
      }
    }, false),
    invalid("document-sampling-out-of-bounds", "document", withSampling(sampledOpenAi, {
      ...sampledOpenAi.profiles.default!.sampling!,
      topP: 2
    }), false),
    invalid("document-sampling-logit-bias-limit", "document", withSampling(sampledOpenAi, {
      ...sampledOpenAi.profiles.default!.sampling!,
      logitBias: Object.fromEntries(
        Array.from({ length: SAMPLING_LOGIT_BIAS_POLICY.maxEntries + 1 }, (_, index) => [String(index), 1])
      )
    }), false),
    // The generated PhraseBiasEntry schema sets additionalProperties: false;
    // the codec has to agree (issue #282 review finding D), or a document
    // the schema rejects could still be accepted and silently lose "typo"
    // on the next round trip.
    invalid("document-sampling-phrase-bias-extra-key", "document", withRawSampling(sampledOpenAi, {
      ...sampledOpenAi.profiles.default!.sampling!,
      phraseBias: [{ phrase: "raven", weight: 4, typo: true }]
    }), false),
    invalid("document-sampling-invalid-mirostat", "document", withSampling(sampledOpenAi, {
      ...sampledOpenAi.profiles.default!.sampling!,
      mirostat: 3
    }), false),
    invalid(
      "document-token-probabilities-out-of-bounds",
      "document",
      withTokenProbabilities(sampledOpenAi, MAX_ALTERNATIVE_TOKENS + 1),
      false
    ),
    invalid(
      "document-continuation-prompt-optimization-invalid",
      "document",
      withRawContinuationPromptOptimization(convertedOpenAi, "compatibility"),
      false
    ),
    invalid(
      "document-reasoning-invalid-value",
      "document",
      withRawReasoning(withReasoningCapability(convertedOpenAi), "thinking"),
      false
    ),
    // The route reports that it returns no reasoning content at all, so an
    // explicit non-`off` value is refused at parse time — the schema alone
    // cannot see that route-level fact, so this one is schema-valid but
    // codec-invalid, exactly like `document-newer-reserved-protocol` above.
    invalid(
      "document-reasoning-on-model-returning-none",
      "document",
      withReasoning(withReasoningCapability(convertedOpenAi, "unsupported"), "marker"),
      true
    ),
    // An undiscovered capability must not narrow the row: whether an
    // arbitrary endpoint emits reasoning is unknowable before the request.
    valid(
      "document-reasoning-on-unproven-model",
      "document",
      withReasoning(convertedOpenAi, "marker")
    ),
    // The generated schema bounds dryBreakers.items with maxLength: 40,
    // which JSON Schema defines as a count of Unicode characters — a
    // 41-character ASCII breaker is exactly what that bound catches. This
    // is a different, narrower claim than the codec's own 40-UTF-8-byte cap
    // (test/settings-v2-codec.test.ts covers the byte cap and the
    // deliberate gap between the two): do not add a case here for a
    // breaker that is under 40 characters but over 40 bytes (for example
    // 14 "€" characters) — the schema accepts that one by design, so
    // asserting schemaValid: false for it would encode a false claim.
    invalid("document-sampling-dry-breakers-character-limit", "document", withSampling(sampledOpenAi, {
      ...sampledOpenAi.profiles.default!.sampling!,
      dryBreakers: ["x".repeat(41)]
    }), false),
    invalid("document-nfd-string", "document", {
      ...INITIAL_SETTINGS_DOCUMENT_V2,
      writing: { defaultAuthorBrief: "Cafe\u0301" }
    }, true),
    invalid("state-invalid-role-matrix", "state", badRole, true),
    invalid("state-activation-hash-mismatch", "state", badHash, true),
    invalid("state-unknown-root-key", "state", { ...staged, surprise: true }, false),
    invalid("state-started-pointer", "state", {
      ...staged,
      lastTransaction: { ...POINTER, phase: "started" }
    }, false),
    ...settingsV2CorpusV3()
  ];
}

function openAiSettings(): GenerationSettings {
  return {
    provider: "openai-compatible",
    baseUrl: "https://api.openai.com/v1",
    model: "test-model",
    apiKeyEnv: "OPENAI_API_KEY",
    temperature: 0.7,
    maxTokens: 2_048,
    systemPrompt: "Continue in the established voice.",
    contextWindow: 32_768
  };
}

function subscriptionPlanDocument(
  document: SettingsDocumentV2,
  preset: "chatgpt-plan" | "claude-plan",
  protocol: "openai-codex-responses" | "anthropic-subscription-messages"
): SettingsDocumentV2 {
  const connection = document.connections["migrated:connection"]!;
  return {
    ...document,
    connections: {
      ...document.connections,
      "migrated:connection": {
        ...connection,
        name: preset === "chatgpt-plan" ? "ChatGPT plan" : "Claude plan",
        preset,
        protocol,
        baseUrl: null,
        auth: { type: "none" },
        headers: []
      }
    }
  };
}

function valid(
  name: string,
  kind: SettingsV2CorpusCase["kind"],
  value: SettingsDocumentV2 | SettingsStateV2
): SettingsV2CorpusCase {
  const text = kind === "document"
    ? formatSettingsDocumentV2(value as SettingsDocumentV2)
    : formatSettingsStateV2(value as SettingsStateV2);
  return validText(name, kind, text);
}

function validText(
  name: string,
  kind: SettingsV2CorpusCase["kind"],
  text: string
): SettingsV2CorpusCase {
  return { name, kind, valid: true, schemaValid: true, text };
}

function invalid(
  name: string,
  kind: SettingsV2CorpusCase["kind"],
  value: unknown,
  schemaValid: boolean
): SettingsV2CorpusCase {
  return invalidText(name, kind, canonicalJson(value), schemaValid);
}

function invalidText(
  name: string,
  kind: SettingsV2CorpusCase["kind"],
  text: string,
  schemaValid: boolean
): SettingsV2CorpusCase {
  return { name, kind, valid: false, schemaValid, text };
}
