import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { runLocalAgent } from "./local-agent";

// Exercise the real process boundary using only local, temporary CLI stand-ins.
const posix = { skip: process.platform === "win32" };
async function fixture(t: TestContext, name: "codex" | "codebuddy", script: string) {
  const dir = await mkdtemp(join(tmpdir(), "jobpilot-cli-test-"));
  const env = {
    PATH: [dir, dirname(process.execPath)].join(delimiter),
    HOME: dir,
    HTTPS_PROXY: "https://example.invalid",
    DATABASE_URL: "mock-database",
    OPENAI_API_KEY: "mock-openai",
    CODEBUDDY_API_KEY: "mock-codebuddy",
    CODEBUDDY_AUTH_TOKEN: "mock-auth",
    CODEX_API_KEY: "mock-codex",
    NODE_OPTIONS: "--no-deprecation",
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  t.after(async () => {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(join(dir, name), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const input = fs.readFileSync(0, "utf8");
${script}
`, { mode: 0o700 });
  Object.assign(process.env, env);
  return dir;
}

test("Codex authenticates before receiving a private prompt and only returns the final answer", posix, async (t) => {
  await fixture(t, "codex", `
    if (args[0] === "login" && args[1] === "status" && input === "") {
      fs.writeFileSync("checked", "");
      console.error("Logged in using ChatGPT");
    } else if (args[0] === "exec" && fs.existsSync("checked")) {
      console.error("ignored diagnostic");
      console.log(JSON.stringify({ args, input, env: process.env, cwd: process.cwd() }));
    } else process.exit(1);
  `);
  const prompt = "岗位\n--model not-a-flag $(irrelevant) '📄'";
  const { args, input, env, cwd } = JSON.parse(await runLocalAgent("codex", prompt, 5000));
  assert.equal(input, prompt);
  assert.ok(!args.includes(prompt) && args.includes("--ephemeral") && args.includes("--ignore-user-config") && args.includes("--ignore-rules"));
  assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
  for (const setting of ["features.shell_tool=false", "features.hooks=false", "features.apps=false", "features.plugins=false", 'web_search="disabled"',
    "features.browser_use=false", "features.computer_use=false", "features.host_skills_read=false", "project_doc_max_bytes=0",
    "features.multi_agent_v2=false", "features.unified_exec=false", "features.js_repl=false", "features.image_generation=false"]) {
    assert.ok(args.includes(setting), setting);
  }
  assert.deepEqual([env.HOME, env.HTTPS_PROXY], [process.env.HOME, process.env.HTTPS_PROXY]);
  for (const key of ["DATABASE_URL", "OPENAI_API_KEY", "CODEX_API_KEY", "CODEBUDDY_API_KEY", "CODEBUDDY_AUTH_TOKEN", "NODE_OPTIONS"]) {
    assert.equal(env[key], undefined);
  }
  assert.notEqual(cwd, process.cwd());
  assert.equal(existsSync(cwd), false);
});

test("a successful Codex API key login does not authorize subscription use", posix, async (t) => {
  const dir = await fixture(t, "codex", `
    if (args[0] === "exec" || input) fs.writeFileSync(process.env.HOME + "/unexpected", input);
    console.error("API key configured - fake***credential");
  `);
  await assert.rejects(runLocalAgent("codex", "private", 5000), { message: "AGENT_LOGIN_REQUIRED" });
  assert.equal(existsSync(join(dir, "unexpected")), false);
});

test("WorkBuddy uses a tool-free one-shot session and strips the CLI metadata", posix, async (t) => {
  await fixture(t, "codebuddy", `
    const options = JSON.parse(args[args.indexOf("--settings") + 1]);
    if (!options.disableAllHooks || !args.includes("-p") || !args.includes("--strict-mcp-config")
       || !args.includes("--no-session-persistence") || args[args.indexOf("--tools") + 1] !== ""
       || args[args.indexOf("--setting-sources") + 1] !== "none"
       || process.env.CODEBUDDY_API_KEY_DISABLED !== "1" || process.env.CODEBUDDY_API_KEY || process.env.CODEBUDDY_AUTH_TOKEN) process.exit(1);
    console.log(JSON.stringify({ subtype: "success", result: input, session_id: "do not return" }));
  `);
  assert.equal(await runLocalAgent("workbuddy", '{"answer":true}', 5000), '{"answer":true}');
});

test("CLI errors, invalid output and excessive output return only safe errors", posix, async (t) => {
  await fixture(t, "codebuddy", `
    if (input === "invalid") console.log("invalid envelope with private contents");
    if (input === "login") console.log(JSON.stringify({ is_error: true, result: "请先登录 private" }));
    if (input === "failed") { console.error("private details"); process.exit(1); }
    if (input === "excess") process.stdout.write("x".repeat(3 * 1024 * 1024));
  `);
  for (const input of ["invalid", "failed", "excess"]) {
    await assert.rejects(runLocalAgent("workbuddy", input, 5000), { message: "AGENT_REQUEST_FAILED" });
  }
  await assert.rejects(runLocalAgent("workbuddy", "login", 5000), { message: "AGENT_LOGIN_REQUIRED" });
});

test("timed-out launchers and their workers are stopped and the workspace is removed", posix, async (t) => {
  const dir = await fixture(t, "codebuddy", `
    const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"]);
    fs.writeFileSync(process.env.HOME + "/worker.json", JSON.stringify({ pid: child.pid, cwd: process.cwd() }));
    setTimeout(() => {}, 10000);
  `);
  await assert.rejects(runLocalAgent("workbuddy", "private", 2500), { message: "AGENT_TIMEOUT" });
  const { pid, cwd } = JSON.parse(await readFile(join(dir, "worker.json"), "utf8"));
  assert.equal(existsSync(cwd), false);
  // Orphaned children can briefly be visible while the system reaps their processes.
  for (let i = 0; i < 20; i++) {
    try { process.kill(pid, 0); }
    catch (error) { assert.equal((error as NodeJS.ErrnoException).code, "ESRCH"); return; }
    if (process.platform === "linux") {
      const status = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
      if (/^State:\s+Z/m.test(status)) return; // Some containers never reap orphaned zombies.
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail("worker survived timeout");
});

test("revoking a bridge interrupts a running command and prevents any further launch", posix, async (t) => {
  const dir = await fixture(t, "codebuddy", `
    fs.writeFileSync(process.env.HOME + "/running", process.cwd());
    setTimeout(() => {}, 10000);
  `);
  const running = join(dir, "running");
  const controller = new AbortController();
  const request = runLocalAgent("workbuddy", "private", 8000, controller.signal);
  const rejection = assert.rejects(request, { message: "AGENT_REQUEST_FAILED" });
  for (let i = 0; i < 200 && !existsSync(running); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  controller.abort(new Error("private cancellation details"));
  await rejection;
  const cwd = await readFile(running, "utf8");
  assert.equal(existsSync(cwd), false);
  await rm(running);
  await assert.rejects(runLocalAgent("workbuddy", "private", 5000, controller.signal), { message: "AGENT_REQUEST_FAILED" });
  assert.equal(existsSync(running), false);
});
