import type { SubscriptionProtocolV2 } from "../shared/settings-v2-types.js";

/** The one server-side mapping from settings protocols to Pi providers. */
export const SUBSCRIPTION_PROTOCOLS = Object.freeze({
  chatgpt: "openai-codex-responses",
  claude: "anthropic-subscription-messages"
} as const);

export function subscriptionProviderForProtocol(
  value: SubscriptionProtocolV2
): "openai-codex" | "anthropic" {
  return value === SUBSCRIPTION_PROTOCOLS.chatgpt
    ? "openai-codex"
    : "anthropic";
}
