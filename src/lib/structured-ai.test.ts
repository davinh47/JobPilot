import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { AI_BASE_URLS } from "./ai-provider-config";
import { aiModelOptions } from "./ai-models";
import { requestStructuredAiJsonWithKey } from "./structured-ai";

test("OpenAI model IDs reach the Responses API unchanged and local agents cannot use an API key", async () => {
  const request = {
    apiBaseUrl: AI_BASE_URLS.openai, apiKey: "test-only", system: "Connection test",
    user: "Reply in JSON", schema: z.object({ ok: z.literal(true) }),
  };
  for (const model of aiModelOptions.openai) {
    const result = await requestStructuredAiJsonWithKey({
      ...request, provider: "openai", model,
      fetcher: async (url, options) => {
        assert.equal(url, "https://api.openai.com/v1/responses");
        assert.equal(JSON.parse(String(options?.body)).model, model);
        return Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: '{"ok":true}' }] }] });
      },
    });
    assert.deepEqual(result, { ok: true });
  }
  await assert.rejects(requestStructuredAiJsonWithKey({
    ...request, provider: "openai", model: "gpt-6.2-sol", apiBaseUrl: "https://example.com/v1",
    fetcher: async () => { throw new Error("Unexpected network request"); },
  }), /Unsupported AI endpoint/);
  for (const provider of ["codex", "workbuddy"]) {
    await assert.rejects(requestStructuredAiJsonWithKey({
      ...request, provider, model: provider + "-default",
      fetcher: async () => { throw new Error("Unexpected network request"); },
    }), /Agents cannot use API keys/);
  }
});
