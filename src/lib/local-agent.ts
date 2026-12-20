import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

type Provider = "codex" | "workbuddy";
type Failure = "AGENT_UNAVAILABLE" | "AGENT_LOGIN_REQUIRED" | "AGENT_TIMEOUT" | "AGENT_REQUEST_FAILED";
class AgentError extends Error {
  constructor(code: Failure) { super(code); }
}

const maxBytes = 2 * 1024 * 1024;
const windows = process.platform === "win32";
const bundled = {
  codex: [
    "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
    "/Applications/Codex.app/Contents/Resources/codex",
  ],
  workbuddy: ["/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy"],
};

async function executable(provider: Provider, path: string) {
  // Limit discovery to fixed CLI names. Never interpret settings or job data as a command.
  // The "cbc" alias can refer to an unrelated command (e.g. the COIN-OR solver).
  const name = provider === "codex" ? "codex" : "codebuddy";
  const candidates = path.split(delimiter).filter(isAbsolute)
    .map((dir) => join(dir, windows ? name + ".exe" : name));
  if (process.platform === "darwin") candidates.push(...bundled[provider]);
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch { /* Try the next installation. */ }
  }
  throw new AgentError("AGENT_UNAVAILABLE");
}

function environment(provider: Provider, cwd: string) {
  // The CLI owns its login. Don't pass JobPilot secrets, API key overrides or Node startup options.
  const env: NodeJS.ProcessEnv = { TMPDIR: cwd, TMP: cwd, TEMP: cwd, NO_COLOR: "1", NODE_ENV: "production" };
  for (const key of [
    "HOME", "PATH", "LANG", "LC_ALL", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "SystemRoot",
    "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (provider === "codex" && process.env.CODEX_HOME) env.CODEX_HOME = process.env.CODEX_HOME;
  if (provider === "workbuddy") env.CODEBUDDY_API_KEY_DISABLED = "1";
  return env;
}

const codexArgs = [
  "exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
  "--sandbox", "read-only", "--no-subagents", "--color", "never",
  "-c", 'approval_policy="never"', "-c", 'web_search="disabled"', "-c", "mcp_servers={}", "-c", "project_doc_max_bytes=0",
  ...["hooks", "shell_tool", "unified_exec", "shell_snapshot", "js_repl", "apps", "plugins", "memories",
    "view_image", "image_generation", "multi_agent", "multi_agent_v2", "browser_use", "computer_use",
    "host_skills_read", "skill_mcp_dependency_install"]
    .flatMap((feature) => ["-c", "features." + feature + "=false"]),
  "-",
];

const workbuddyArgs = [
  "-p", "--input-format", "text", "--output-format", "json", "--max-turns", "1",
  "--tools", "", "--strict-mcp-config", "--permission-mode", "dontAsk", "--no-session-persistence",
  // CodeBuddy 2.115 treats an empty --setting-sources value as the default set.
  "--setting-sources", "none", "--settings", '{"disableAllHooks":true}',
];

function failure(diagnostic: string) {
  const loginRequired = /\b(?:401|unauthenticated|unauthorized|not logged in|login required|authentication required|invalid credentials|token expired)\b|please (?:sign|log) in|未登录|请.{0,5}登录|登录.{0,6}(?:过期|失效)/i;
  return new AgentError(loginRequired.test(diagnostic) ? "AGENT_LOGIN_REQUIRED" : "AGENT_REQUEST_FAILED");
}

function invoke(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, input: string, deadline: number, signal?: AbortSignal) {
  return new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (signal?.aborted) return reject(new AgentError("AGENT_REQUEST_FAILED"));
    if (remaining <= 0) return reject(new AgentError("AGENT_TIMEOUT"));
    const child = spawn(command, args, { cwd, env, detached: !windows, windowsHide: true, shell: false });
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let bytes = 0;
    let stopped = false;
    const abort = () => stop("AGENT_REQUEST_FAILED");
    const timer = setTimeout(() => stop("AGENT_TIMEOUT"), remaining);
    signal?.addEventListener("abort", abort, { once: true });
    function cleanup() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
    function stop(reason: Failure) {
      if (stopped) return;
      stopped = true;
      cleanup();
      // CLI launchers may fork a native worker. Stop its whole process group on timeout.
      if (child.pid) {
        try {
          if (!windows) process.kill(-child.pid, "SIGKILL");
          else {
            const killer = spawn(join(env.SystemRoot!, "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", env });
            killer.once("error", () => child.kill());
          }
        } catch { child.kill("SIGKILL"); }
      }
      reject(new AgentError(reason));
    }
    function collect(target: Buffer[], chunk: Buffer) {
      if (stopped) return;
      bytes += chunk.length;
      if (bytes > maxBytes) return stop("AGENT_REQUEST_FAILED");
      target.push(chunk);
    }
    child.stdout.on("data", (chunk: Buffer) => collect(stdout, chunk));
    child.stderr.on("data", (chunk: Buffer) => collect(stderr, chunk));
    child.once("error", () => stop("AGENT_UNAVAILABLE"));
    child.once("close", (code) => {
      if (stopped) return;
      stopped = true;
      cleanup();
      resolve({ stdout: Buffer.concat(stdout).toString().trim(), stderr: Buffer.concat(stderr).toString().trim(), code });
    });
    // An unauthenticated CLI can close stdin early. Its exit status carries the useful error.
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") stop("AGENT_REQUEST_FAILED");
    });
    child.stdin.end(input);
  });
}

export async function runLocalAgent(provider: Provider, prompt: string, timeoutMs: number, signal?: AbortSignal): Promise<string> {
  if (provider !== "codex" && provider !== "workbuddy") throw new AgentError("AGENT_UNAVAILABLE");
  if (signal?.aborted) throw new AgentError("AGENT_REQUEST_FAILED");
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new AgentError("AGENT_TIMEOUT");
  if (!prompt.trim() || Buffer.byteLength(prompt) > maxBytes) throw new AgentError("AGENT_REQUEST_FAILED");
  const deadline = Date.now() + timeoutMs;
  let cwd: string | undefined;
  try {
    cwd = await mkdtemp(join(tmpdir(), "jobpilot-agent-"));
    const env = environment(provider, cwd);
    const command = await executable(provider, env.PATH ?? "");
    if (provider === "codex") {
      const auth = await invoke(command, ["login", "status"], cwd, env, "", deadline, signal);
      // Codex reports its auth method on stderr and can exit successfully with API-key auth.
      if (auth.code !== 0 || !/^Logged in (?:using|with) ChatGPT\s*$/im.test(auth.stderr + "\n" + auth.stdout)) {
        throw new AgentError("AGENT_LOGIN_REQUIRED");
      }
    }
    const { code, stdout, stderr } = await invoke(command, provider === "codex" ? codexArgs : workbuddyArgs, cwd, env, prompt, deadline, signal);
    if (code !== 0 || !stdout) throw failure(stderr + "\n" + stdout);
    if (provider === "codex") return stdout;
    const envelope = JSON.parse(stdout);
    if (envelope.is_error || (envelope.subtype && envelope.subtype !== "success")) throw failure(stdout);
    if (envelope.structured_output != null) return JSON.stringify(envelope.structured_output);
    if (typeof envelope.result !== "string" || !envelope.result.trim()) throw failure(stdout);
    return envelope.result.trim();
  } catch (error) {
    if (error instanceof AgentError) throw error;
    throw new AgentError("AGENT_REQUEST_FAILED");
  } finally {
    if (cwd) await rm(cwd, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }
}
