export const AI_BASE_URLS = {
  deepseek: "https://api.deepseek.com",
  openai: "https://api.openai.com/v1",
} as const;

export type ApiProvider = keyof typeof AI_BASE_URLS;
export const agentProviders = ["codex", "workbuddy"] as const;
export type AgentProvider = typeof agentProviders[number];
export type AiProvider = ApiProvider | AgentProvider;

export function isAgentProvider(provider: string): provider is AgentProvider {
  return provider === "codex" || provider === "workbuddy";
}

export function aiProviderName(provider: string) {
  switch (provider) {
    case "openai": return "OpenAI";
    case "deepseek": return "DeepSeek";
    case "codex": return "Codex";
    case "workbuddy": return "WorkBuddy";
    default: return "AI";
  }
}

export function canonicalAiBaseUrl(provider: ApiProvider, value: string) {
  const normalized = value.replace(/\/+$/, "");
  return normalized === AI_BASE_URLS[provider] ? AI_BASE_URLS[provider] : null;
}

export function providerHasHostedWebSearch(provider: string) {
  return provider === "openai" || provider === "deepseek";
}

export function providerSupportsAutomaticDiscovery(provider: string) {
  return provider === "openai" || provider === "deepseek";
}
