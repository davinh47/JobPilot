import type { appSettings } from "@/db/schema";
import { isAgentProvider, type AiProvider, type ApiProvider } from "@/lib/ai-provider-config";

export type AiTaskTier = "lightweight" | "balanced" | "complex" | "web";
export type AiModelStrategy = "economy" | "balanced" | "quality" | "fixed";

export type AiModelCapabilities = {
  contextWindowTokens: number;
  maxOutputTokens: number;
  structuredInputTokens: number;
  defaultTimeoutMs: number;
};

export const aiModelOptions = {
  openai: [
    "gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna", "gpt-6.2-astra",
    "gpt-5.6-luna", "gpt-5.6-terra", "gpt-5.6-sol",
  ],
  deepseek: ["deepseek-v4-flash", "deepseek-v4-pro"],
} as const;

export function modelLabel(model: string) {
  return model.replace(/^gpt-/, "GPT-").replace(/^deepseek-v/, "DeepSeek V")
    .replace(/-([a-z]+)$/, (_, name: string) => " " + name.charAt(0).toUpperCase() + name.slice(1));
}

const modelCapabilities: Record<string, AiModelCapabilities> = {
  ...Object.fromEntries(aiModelOptions.openai.map((id) => [id, {
    contextWindowTokens: 1_050_000, maxOutputTokens: 128_000, structuredInputTokens: 180_000,
    defaultTimeoutMs: id.endsWith("luna") ? 120_000 : id.endsWith("terra") ? 150_000 : 180_000,
  }])),
  "deepseek-v4-flash": { contextWindowTokens: 1_000_000, maxOutputTokens: 384_000, structuredInputTokens: 120_000, defaultTimeoutMs: 120_000 },
  "deepseek-v4-pro": { contextWindowTokens: 1_000_000, maxOutputTokens: 384_000, structuredInputTokens: 120_000, defaultTimeoutMs: 180_000 },
};

const agentLimits = { contextWindowTokens: 64_000, maxOutputTokens: 8_000, structuredInputTokens: 40_000, defaultTimeoutMs: 180_000 };
const providerFallbackCapabilities: Record<AiProvider, AiModelCapabilities> = {
  codex: agentLimits,
  workbuddy: agentLimits,
  openai: { contextWindowTokens: 128_000, maxOutputTokens: 16_000, structuredInputTokens: 80_000, defaultTimeoutMs: 120_000 },
  deepseek: { contextWindowTokens: 64_000, maxOutputTokens: 8_000, structuredInputTokens: 40_000, defaultTimeoutMs: 120_000 },
};

const modelTiers: Record<ApiProvider | "legacyOpenAi", Record<AiTaskTier, string>> = {
  openai: {
    lightweight: "gpt-6-luna",
    balanced: "gpt-6.2-sol",
    complex: "gpt-6.3-astra",
    web: "gpt-6.3-astra",
  },
  legacyOpenAi: {
    lightweight: "gpt-5.6-luna",
    balanced: "gpt-5.6-terra",
    complex: "gpt-5.6-sol",
    web: "gpt-5.6-sol",
  },
  deepseek: {
    lightweight: "deepseek-v4-flash",
    balanced: "deepseek-v4-flash",
    complex: "deepseek-v4-pro",
    web: "deepseek-v4-pro",
  },
};

type Settings = Pick<typeof appSettings.$inferSelect, "aiProvider" | "aiModel" | "aiModelStrategy">;

export function selectAiModel(settings: Settings, taskTier: AiTaskTier) {
  if (isAgentProvider(settings.aiProvider)) return defaultAiModel(settings.aiProvider);
  const provider: ApiProvider = settings.aiProvider === "openai" ? "openai" : "deepseek";
  const selectedModel = (aiModelOptions[provider] as readonly string[]).includes(settings.aiModel)
    ? settings.aiModel
    : defaultAiModel(provider);
  if (settings.aiModelStrategy === "fixed") return selectedModel;

  const normalizedTier = taskTier === "web" ? "complex" : taskTier;
  const routedTier = settings.aiModelStrategy === "economy"
    ? normalizedTier === "complex" ? "balanced" : "lightweight"
    : settings.aiModelStrategy === "quality"
      ? normalizedTier === "lightweight" ? "balanced" : "complex"
      : normalizedTier;
  const tiers = provider === "openai" && selectedModel.startsWith("gpt-5.6-") ? modelTiers.legacyOpenAi : modelTiers[provider];
  return tiers[routedTier];
}

export function defaultAiModel(provider: AiProvider) {
  return isAgentProvider(provider) ? provider + "-default" : modelTiers[provider].balanced;
}

export function aiModelCapabilities(provider: string, model: string) {
  if (isAgentProvider(provider)) return agentLimits;
  if (provider !== "openai" && provider !== "deepseek") throw new Error("Unsupported AI provider");
  return modelCapabilities[model] ?? providerFallbackCapabilities[provider];
}
