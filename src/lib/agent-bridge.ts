import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { and, eq, gt, isNotNull, isNull, lt } from "drizzle-orm";
import { db } from "@/db";
import { agentBridges as bridges, agentMessages as messages } from "@/db/schema";
import type { AgentProvider } from "@/lib/ai-provider-config";
import { requireCloudEnvironment } from "@/lib/deployment";

// The connector can claim and finish tasks for one account and provider only.
// Codes are single-use. A session bearer lives in the connector's memory until exit.
const token = () => randomBytes(32).toString("base64url");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const key = () => Buffer.from(requireCloudEnvironment("JOBPILOT_SECRETS_KEY"), "base64");
const onlineWindowMs = 35_000;

function seal(value: string, context: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from("jobpilot:bridge:" + context));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
}

function open(payload: string, context: string) {
  const buffer = Buffer.from(payload, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key(), buffer.subarray(0, 12));
  decipher.setAAD(Buffer.from("jobpilot:bridge:" + context));
  decipher.setAuthTag(buffer.subarray(12, 28));
  return Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString("utf8");
}

export async function cleanAgentBridge() {
  const now = new Date();
  await db.batch([db.delete(messages).where(lt(messages.expiresAt, now)), db.delete(bridges).where(lt(bridges.expiresAt, now))]);
}

export async function revokeAgentBridge(userId: string) {
  await db.delete(bridges).where(eq(bridges.userId, userId)).run();
}

export async function createBridgeCode(userId: string, provider: AgentProvider) {
  const code = token();
  await db.batch([
    db.delete(bridges).where(eq(bridges.userId, userId)),
    db.insert(bridges).values({ userId, provider, tokenHash: digest(code), expiresAt: new Date(Date.now() + 300_000) }),
  ]);
  return code;
}

export async function exchangeBridgeCode(code: string, provider: AgentProvider) {
  const secret = token();
  const now = new Date();
  const row = await db.update(bridges)
    .set({ tokenHash: digest(secret), pairedAt: now, lastSeenAt: now, expiresAt: new Date(now.getTime() + 8 * 60 * 60_000) })
    .where(and(eq(bridges.tokenHash, digest(code)), eq(bridges.provider, provider), isNull(bridges.pairedAt), gt(bridges.expiresAt, now)))
    .returning({ id: bridges.id }).get();
  return row ? secret : null;
}

export function onlineAgentBridge(userId: string, provider: AgentProvider) {
  return db.select({ id: bridges.id, expiresAt: bridges.expiresAt }).from(bridges).where(and(
    eq(bridges.userId, userId), eq(bridges.provider, provider), isNotNull(bridges.pairedAt),
    gt(bridges.expiresAt, new Date()), gt(bridges.lastSeenAt, new Date(Date.now() - onlineWindowMs)),
  )).get();
}

export async function sessionForToken(secret: string) {
  const row = await db.select({ id: bridges.id, lastSeenAt: bridges.lastSeenAt }).from(bridges).where(and(
    eq(bridges.tokenHash, digest(secret)), isNotNull(bridges.pairedAt), gt(bridges.expiresAt, new Date()),
  )).get();
  if (row && Date.now() - Number(row.lastSeenAt) > 10_000) {
    await db.update(bridges).set({ lastSeenAt: new Date() }).where(eq(bridges.id, row.id)).run();
  }
  return row?.id;
}

export async function claimAgentMessage(bridgeId: string) {
  const now = new Date();
  const pending = and(eq(messages.bridgeId, bridgeId), eq(messages.state, "pending"), gt(messages.expiresAt, now));
  const next = await db.select().from(messages).where(pending).orderBy(messages.expiresAt).limit(1).get();
  if (!next) return null;
  // Compare-and-set prevents two simultaneous polls from executing a paid task twice.
  const claimed = await db.update(messages).set({ state: "running", payload: "" })
    .where(and(eq(messages.id, next.id), pending)).returning({ id: messages.id }).get();
  if (!claimed) return null;
  return { id: next.id, prompt: open(next.payload, bridgeId + next.id + "request"), timeoutMs: next.expiresAt.getTime() - Date.now() };
}

export async function finishAgentMessage(bridgeId: string, id: string, value: string, failed: boolean) {
  return db.update(messages).set({ state: failed ? "failed" : "complete", payload: seal(value, bridgeId + id + "reply") })
    .where(and(eq(messages.id, id), eq(messages.bridgeId, bridgeId), eq(messages.state, "running"), gt(messages.expiresAt, new Date())))
    .returning({ id: messages.id }).get();
}

export async function requestBridgedAgent(userId: string, provider: AgentProvider, prompt: string, timeoutMs: number) {
  if (prompt.length > 1_000_000 || Buffer.byteLength(prompt) > 2 * 1024 * 1024) throw new Error("AGENT_REQUEST_FAILED");
  const bridge = await onlineAgentBridge(userId, provider);
  if (!bridge) throw new Error("AGENT_OFFLINE");
  const id = randomUUID();
  const deadline = Math.min(bridge.expiresAt.getTime(), Date.now() + Math.min(240_000, timeoutMs));
  let checkAfter = Date.now() + 12_000;
  const condition = and(eq(messages.id, id), eq(messages.bridgeId, bridge.id));
  await db.insert(messages).values({
    id, bridgeId: bridge.id, payload: seal(prompt, bridge.id + id + "request"), expiresAt: new Date(deadline),
  }).run();
  try {
    while (Date.now() < deadline) {
      await wait(Math.min(1200, deadline - Date.now()));
      if (Date.now() >= checkAfter) {
        if ((await onlineAgentBridge(userId, provider))?.id !== bridge.id) throw new Error("AGENT_OFFLINE");
        checkAfter = Date.now() + 12_000;
      }
      const row = await db.select().from(messages).where(condition).get();
      if (!row) throw new Error("AGENT_OFFLINE");
      if (row.state === "pending" || row.state === "running") continue;
      const value = open(row.payload, bridge.id + id + "reply");
      if (row.state === "failed") throw new Error(value);
      return value;
    }
    throw new Error("AGENT_TIMEOUT");
  } finally {
    await db.delete(messages).where(condition).run();
  }
}
