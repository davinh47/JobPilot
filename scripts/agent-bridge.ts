import { createInterface } from "node:readline/promises";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { isAgentProvider } from "../src/lib/ai-provider-config";
import { runLocalAgent } from "../src/lib/local-agent";

const taskSchema = z.object({
  task: z.object({ id: z.uuid(), prompt: z.string().max(1_000_000), timeoutMs: z.number().int().max(240_000) }).nullable(),
});

async function post(url: URL, token: string, body: Record<string, string>) {
  const response = await fetch(url, {
    method: "POST", redirect: "error", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(15_000), body: JSON.stringify(body),
  });
  if (response.status === 401) throw new Error("UNPAIRED");
  if (response.status === 409) return null;
  if (!response.ok) throw new Error("UNAVAILABLE");
  return response.json();
}

async function main() {
  const provider = process.argv[2];
  if (!isAgentProvider(provider)) throw new Error("USAGE");
  const origin = new URL(process.env.JOBPILOT_BRIDGE_ORIGIN || "https://try-jobpilot.vercel.app");
  if (origin.protocol !== "https:" || origin.username || origin.password) throw new Error("USAGE");
  const url = new URL("/api/agent-bridge", origin.origin);
  console.log("JobPilot · " + origin.origin + " → " + provider);
  console.log("Only enter a code from your own Settings. This session can use your signed-in agent for up to 8 hours.");
  console.log("请仅输入自己账户设置中的配对码。此会话可使用你的 Agent 额度，最长 8 小时。");
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const code = await terminal.question("配对码 / Pairing code > ").finally(() => terminal.close());
  if (!/^[\w-]{43}$/.test(code.trim())) throw new Error("UNPAIRED");
  const { secret } = z.object({ secret: z.string().regex(/^[\w-]{43}$/) }).parse(await post(url, code.trim(), { action: "pair", provider }));
  console.log("已配对。在设置中点击连接并启用。Paired. Select Connect & enable in Settings. Ctrl+C to stop.");
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  let failures = 0;
  while (!controller.signal.aborted) {
    try {
      const { task } = taskSchema.parse(await post(url, secret, { action: "poll" }));
      failures = 0;
      if (!task) {
        await wait(5000, undefined, { signal: controller.signal });
        continue;
      }
      if (controller.signal.aborted) break;
      const heartbeat = setInterval(() => void post(url, secret, { action: "heartbeat" }).catch((error) => {
        if (error.message === "UNPAIRED") stop();
      }), 15_000);
      try {
        const result = await runLocalAgent(provider, task.prompt, task.timeoutMs - 1500, controller.signal)
          .then((value) => ({ action: "complete", value }))
          .catch((error: unknown) => ({
            action: "failed",
            value: error instanceof Error && /^AGENT_(UNAVAILABLE|LOGIN_REQUIRED|TIMEOUT)$/.test(error.message)
              ? error.message : "AGENT_REQUEST_FAILED",
          }));
        const response = result.value.length > 512_000 || Buffer.byteLength(JSON.stringify(result)) > 2_090_000
          ? { action: "failed", value: "AGENT_REQUEST_FAILED" } : result;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await post(url, secret, { id: task.id, ...response });
            break;
          } catch (error) {
            if (attempt === 2 || controller.signal.aborted || (error instanceof Error && error.message === "UNPAIRED")) throw error;
            await wait(1000);
          }
        }
      } finally {
        clearInterval(heartbeat);
      }
    } catch (error) {
      if (controller.signal.aborted) break;
      if (error instanceof Error && error.message === "UNPAIRED") throw error;
      if (++failures >= 4) throw new Error("UNAVAILABLE");
      await wait(failures * 3000);
    }
  }
}

void main().catch((error: unknown) => {
  const code = error instanceof Error ? error.message : "";
  console.error(code === "USAGE" ? "npm run agent:bridge -- codex | workbuddy · HTTPS origins only"
    : code === "UNPAIRED" ? "配对已失效，请重新配对。Session invalid or expired. Pair again."
      : "连接器不可用，请检查网络和 Cloud 地址。Check connectivity and the Cloud origin.");
  process.exitCode = 1;
});
