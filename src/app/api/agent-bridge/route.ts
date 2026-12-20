import { z } from "zod";
import { agentProviders } from "@/lib/ai-provider-config";
import { claimAgentMessage, exchangeBridgeCode, finishAgentMessage, sessionForToken } from "@/lib/agent-bridge";
import { isCloudDeployment } from "@/lib/deployment";
import { consumeRateLimit } from "@/lib/rate-limit";

const requestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pair"), provider: z.enum(agentProviders) }),
  z.object({ action: z.literal("poll") }),
  z.object({ action: z.literal("heartbeat") }),
  z.object({ action: z.literal("complete"), id: z.uuid(), value: z.string().min(1).max(512_000) }),
  z.object({ action: z.literal("failed"), id: z.uuid(), value: z.enum(["AGENT_UNAVAILABLE", "AGENT_LOGIN_REQUIRED", "AGENT_TIMEOUT", "AGENT_REQUEST_FAILED"]) }),
]);

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

// No browser session or user ID is accepted on this endpoint.
export async function POST(request: Request) {
  if (!isCloudDeployment) return reply(null, 404);
  const token = /^Bearer ([\w-]{43})$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return reply(null, 401);
  const size = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(size) || size < 1 || size > 2_100_000) return reply(null, 413);
  if (request.headers.get("content-type") !== "application/json" || request.headers.has("content-encoding")) return reply(null, 415);
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reply(null, 400);
  const data = parsed.data;
  if (data.action === "pair") {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0] ?? "unknown";
    if (!(await consumeRateLimit("agent-pair", ip, { limit: 20, windowMs: 60_000 })).allowed) return reply(null, 429);
    const secret = await exchangeBridgeCode(token, data.provider);
    return secret ? reply({ secret }) : reply(null, 401);
  }
  const bridgeId = await sessionForToken(token);
  if (!bridgeId) return reply(null, 401);
  if (data.action === "heartbeat") return reply({ ok: true });
  if (data.action === "poll") return reply({ task: await claimAgentMessage(bridgeId) });
  const saved = await finishAgentMessage(bridgeId, data.id, data.value, data.action === "failed");
  return saved ? reply({ ok: true }) : reply(null, 409);
}
