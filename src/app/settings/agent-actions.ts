"use server";

import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { db } from "@/db";
import { appSettings } from "@/db/schema";
import { createBridgeCode, revokeAgentBridge } from "@/lib/agent-bridge";
import { friendlyAgentError } from "@/lib/agent-errors";
import { defaultAiModel } from "@/lib/ai-models";
import { agentProviders, aiProviderName } from "@/lib/ai-provider-config";
import { requestStructuredAiJson } from "@/lib/ai-provider";
import { getCurrentUser } from "@/lib/current-user";
import { isCloudDeployment } from "@/lib/deployment";
import { consumeRateLimit } from "@/lib/rate-limit";

export type AgentState = { error?: string; success?: string; code?: string };

async function localRequest() {
  const request = await headers();
  const host = request.get("host");
  const origin = request.get("origin");
  return Boolean(host && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host) &&
    (origin === "http://" + host || origin === "https://" + host));
}

async function disconnect(userId: string) {
  if (isCloudDeployment) await revokeAgentBridge(userId);
  await db.update(appSettings).set({ aiEnabled: false, webSearchEnabled: false, updatedAt: new Date() })
    .where(and(eq(appSettings.userId, userId), inArray(appSettings.aiProvider, [...agentProviders]))).run();
}

export async function updateAgent(_: AgentState, formData: FormData): Promise<AgentState> {
  const parsed = z.object({
    provider: z.enum(agentProviders),
    intent: z.enum(["connect", "disconnect", "pair"]),
    locale: z.enum(["zh", "en"]),
  }).safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Invalid agent settings" };
  const { provider, intent, locale } = parsed.data;
  const text = (zh: string, en: string) => locale === "zh" ? zh : en;
  const user = await getCurrentUser();
  if (!user) return { error: text("请先登录。", "Please sign in first.") };
  if (!isCloudDeployment && !await localRequest()) {
    return { error: text("请在运行 JobPilot 的电脑上打开 localhost 或 127.0.0.1。", "Open localhost or 127.0.0.1 on the computer running JobPilot.") };
  }
  if (intent === "disconnect") {
    await disconnect(user.id);
    revalidatePath("/", "layout");
    return { success: text("已断开连接。官方客户端仍保持登录。", "Disconnected. Your CLI stays signed in.") };
  }
  if (!(await consumeRateLimit("agent-connect", user.id, { limit: 8, windowMs: 60_000 })).allowed) {
    return { error: text("请稍后重试。", "Please try again in a minute.") };
  }
  if (intent === "pair") {
    if (!isCloudDeployment) return { error: text("本地版无需配对。", "Local mode needs no pairing.") };
    await disconnect(user.id);
    const code = await createBridgeCode(user.id, provider);
    revalidatePath("/settings");
    return { code };
  }
  const model = defaultAiModel(provider);
  try {
    await requestStructuredAiJson({
      userId: user.id, provider, model, apiBaseUrl: "", taskType: "agent_connection_test",
      system: "This is a connection test.", user: "Return exactly {\"ok\":true}.",
      schema: z.object({ ok: z.literal(true) }), timeoutMs: 60_000,
    });
  } catch (error) {
    const message = error instanceof Error && error.message.startsWith("AGENT_") ? error.message : "AGENT_REQUEST_FAILED";
    return { error: friendlyAgentError(message, locale) };
  }
  const values = {
    aiEnabled: true, aiProvider: provider, aiModel: model, aiBaseUrl: "", aiModelStrategy: "fixed" as const,
    webSearchEnabled: false, updatedAt: new Date(),
  };
  await db.insert(appSettings).values({ userId: user.id, ...values })
    .onConflictDoUpdate({ target: appSettings.userId, set: values }).run();
  revalidatePath("/", "layout");
  const name = aiProviderName(provider);
  return { success: text(name + " 已连接并启用。", name + " connected and enabled.") };
}
