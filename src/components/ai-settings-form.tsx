"use client";

import { useActionState, useEffect, useState } from "react";
import { Check, KeyRound, Laptop, Plug, Save, Unplug } from "lucide-react";
import { deleteAiApiKey, saveAiSettings, testAiConnection, type FormState } from "@/app/actions";
import { ConfirmDeleteButton } from "@/components/confirm-delete-button";
import type { Locale } from "@/lib/i18n";
import { aiModelOptions, defaultAiModel, modelLabel, selectAiModel, type AiModelStrategy } from "@/lib/ai-models";
import { aiProviderName, agentProviders, isAgentProvider, type AgentProvider, type ApiProvider } from "@/lib/ai-provider-config";
import { updateAgent, type AgentState } from "@/app/settings/agent-actions";

const initialState: FormState = {};

function usePending(pending: boolean, setBusy: (value: boolean) => void) {
  useEffect(() => { setBusy(pending); }, [pending, setBusy]);
}

type Props = {
  locale: Locale;
  enabled: boolean;
  provider: string;
  model: string;
  modelStrategy: AiModelStrategy;
  deepseekKeyConfigured: boolean;
  openaiKeyConfigured: boolean;
  cloudDeployment: boolean;
  agentOffline: boolean;
};
type Mode = ApiProvider | "agent";

export function AiSettingsForm(props: Props) {
  const { locale, provider, enabled, agentOffline } = props;
  const text = (zh: string, en: string) => locale === "zh" ? zh : en;
  const [mode, setMode] = useState<Mode>(isAgentProvider(provider) ? "agent" : provider === "openai" ? "openai" : "deepseek");
  const [selected, setSelected] = useState<AgentProvider>(isAgentProvider(provider) ? provider : "codex");
  const [busy, setBusy] = useState(false);

  return <section className="ai-settings-form" data-tour="ai-settings">
    <div className="ai-settings-head">
      <span className="settings-icon"><KeyRound size={19} /></span>
      <div><h2>{text("AI 辅助", "AI assistance")}</h2>
        <p>{enabled ? aiProviderName(provider) + (agentOffline ? text(" · 连接器离线", " · Connector offline") : text(" · 已启用", " · Enabled")) : text("尚未开启。简历编辑和申请管理仍可使用。", "Off. Resume editing and application tracking are available.")}</p>
      </div>
    </div>
    <div className="ai-provider-tabs" role="group" aria-label={text("AI 提供商", "AI provider")}>
      {(["openai", "deepseek", "agent"] as const).map((item) =>
        <button aria-pressed={mode === item} className={mode === item ? "active" : ""} disabled={busy} key={item} onClick={() => setMode(item)} type="button">
          {item === "agent" ? text("本机 Agent", "Local agent") : aiProviderName(item)}
        </button>)}
    </div>
    {mode === "agent" ? <>
      <div className="agent-choices" role="group" aria-label={text("选择本机 Agent", "Choose a desktop agent")}>
        {agentProviders.map((agent) => <button key={agent} type="button" aria-pressed={selected === agent} disabled={busy} onClick={() => setSelected(agent)}>
          <strong>{aiProviderName(agent)}</strong>
          <small>{agent === "codex" ? text("ChatGPT 订阅", "ChatGPT plan") : text("腾讯账号积分", "Account credits")}</small>
          {selected === agent ? <Check aria-hidden size={18} /> : null}
        </button>)}
      </div>
      <AgentForm key={selected} {...props} agent={selected} setBusy={setBusy} />
    </> : <ApiForm key={mode} {...props} api={mode} setBusy={setBusy} />}
  </section>;
}

function ApiForm({ locale, enabled: initialEnabled, provider: savedProvider, api: provider, model: initialModel, modelStrategy: initialModelStrategy, deepseekKeyConfigured, openaiKeyConfigured, cloudDeployment, setBusy }: Props & { api: ApiProvider; setBusy: (value: boolean) => void }) {
  const [state, action, pending] = useActionState(saveAiSettings, initialState);
  const [testState, testAction, testPending] = useActionState(testAiConnection, initialState);
  const [feedback, setFeedback] = useState<"test" | "save" | null>(null);
  const models: readonly string[] = aiModelOptions[provider];
  const [model, setModel] = useState(models.includes(initialModel) ? initialModel : defaultAiModel(provider));
  const [modelStrategy, setModelStrategy] = useState<AiModelStrategy>(savedProvider === provider ? initialModelStrategy : "balanced");
  const [enabled, setEnabled] = useState(initialEnabled);
  const text = (zh: string, en: string) => locale === "zh" ? zh : en;
  const selected = { name: aiProviderName(provider) };
  const keyConfigured = provider === "deepseek" ? deepseekKeyConfigured : openaiKeyConfigured;
  const route = (["lightweight", "balanced", "complex"] as const)
    .map((tier) => modelLabel(selectAiModel({ aiProvider: provider, aiModel: model, aiModelStrategy: modelStrategy }, tier)))
    .filter((name, index, all) => all.indexOf(name) === index).join(" / ");
  usePending(pending || testPending, setBusy);
  return <form action={action} className="ai-mode-form" onChange={() => setFeedback(null)}
    onSubmit={(event) => setFeedback((event.nativeEvent as SubmitEvent).submitter?.id === "check-api" ? "test" : "save")}>
    <input name="locale" type="hidden" value={locale} />
    <input name="aiProvider" type="hidden" value={provider} />
    <label className="switch-control">
      <input aria-label={text("AI 辅助", "AI assistance")} checked={enabled} onChange={(event) => setEnabled(event.target.checked)} name="aiEnabled" type="checkbox" />
      <span /><strong>{text("启用 AI", "Enable AI")}</strong>
    </label>
    <div className="ai-settings-fields">
      <label>{selected.name} API Key<input autoComplete="off" name="apiKey" placeholder={keyConfigured ? "••••••••••••••••" : "sk-..."} type="password" /><small>{keyConfigured ? text("已配置；留空将保留现有 Key。", "Configured; leave blank to keep it.") : cloudDeployment ? text("Key 加密保存在云端，仅供 JobPilot 后端调用。", "The key is encrypted in your cloud account and used only by the JobPilot backend.") : text("Key 仅保存在本机，保存后不会回传浏览器。", "The key stays on your device and is never returned to the browser.")}</small></label>
      {cloudDeployment ? <p className="provider-update-note">{text(
        "Cloud Key 使用 AES-256-GCM 静态加密，保存后不会回传到浏览器；执行 AI 任务时由 JobPilot 后端解密并发送给所选服务商。这不是零知识加密，建议使用单独创建并设置消费限制的 Key。",
        "Cloud keys are encrypted at rest with AES-256-GCM and are never returned to the browser after saving. The JobPilot backend decrypts the key only to send your AI requests to the selected provider. This is not zero-knowledge encryption; use a separate key with a provider spending limit.",
      )}</p> : null}
      <div className="form-row two-columns">
        <label>{text("模型", "Model")}<select name="aiModel" onChange={(event) => { setModel(event.target.value); setModelStrategy("fixed"); }} value={model}>{models.map((item) => <option key={item} value={item}>{modelLabel(item)}</option>)}</select></label>
        <label>{text("任务模型路由", "Task model routing")}<select name="aiModelStrategy" onChange={(event) => setModelStrategy(event.target.value as AiModelStrategy)} value={modelStrategy}><option value="economy">{text("节省成本", "Economy")}</option><option value="balanced">{text("均衡（推荐）", "Balanced (recommended)")}</option><option value="quality">{text("质量优先", "Quality first")}</option><option value="fixed">{text("固定使用所选模型", "Always use selected model")}</option></select></label>
      </div>
      <p className="provider-update-note">{modelStrategy === "fixed"
        ? text(`所有任务都使用 ${model}。`, `Every task uses ${model}.`)
        : text("按任务难度分配模型，手动选择将切换为固定模式。", "Routing by task difficulty. Choosing a model switches to fixed mode.") + " " + route}</p>
      {keyConfigured ? <div className="ai-key-delete-row"><span>{cloudDeployment ? text(`${selected.name} API Key 已加密保存在账户中`, `${selected.name} API key is encrypted in your account`) : text(`${selected.name} API Key 已保存在本机`, `${selected.name} API key is stored locally`)}</span><ConfirmDeleteButton cancelLabel={text("取消", "Cancel")} confirmAction={deleteAiApiKey} confirmLabel={text("确认删除", "Delete key")} description={cloudDeployment ? text(`将删除账户中加密保存的 ${selected.name} API Key。若当前正在使用该提供商，AI 辅助也会关闭。`, `This removes the encrypted ${selected.name} API key from your account. AI assistance will also turn off if this is the active provider.`) : text(`将删除保存在本机的 ${selected.name} API Key。若当前正在使用该提供商，AI 辅助也会关闭。`, `This removes the locally stored ${selected.name} API key. AI assistance will also turn off if this is the active provider.`)} title={text(`删除 ${selected.name} API Key？`, `Delete ${selected.name} API key?`)} triggerLabel={text("删除 API Key", "Delete API key")} triggerStyle="delete-button" /></div> : null}
    </div>
    {feedback === "save" && !pending && state.error ? <p className="form-error" role="alert">{state.error}</p> : null}
    {feedback === "save" && !pending && state.success ? <p className="form-success" role="status">{state.success}</p> : null}
    {feedback === "test" && !testPending && testState.error ? <p className="form-error" role="alert">{testState.error}</p> : null}
    {feedback === "test" && !testPending && testState.success ? <p className="form-success" role="status">{testState.success}</p> : null}
    <div className="settings-form-footer"><p>{isAgentProvider(savedProvider) && initialEnabled ? text("保存会断开当前 Agent。API 用量单独计费。", "Saving disconnects your agent. API usage is billed separately.") : text("API 用量由服务商单独计费。", "API usage is billed separately by the provider.")}</p><div><button className="button button-secondary" disabled={pending || testPending} formAction={testAction} id="check-api" type="submit">{testPending ? text("测试中…", "Testing…") : text("测试连接", "Test connection")}</button><button className="button button-primary" disabled={pending || testPending} type="submit"><Save size={16} />{pending ? text("保存中…", "Saving…") : text("保存", "Save")}</button></div></div>
  </form>;
}

function AgentForm({ locale, cloudDeployment, agent, enabled, provider, setBusy }: Props & { agent: AgentProvider; setBusy: (value: boolean) => void }) {
  const [state, action, pending] = useActionState<AgentState, FormData>(updateAgent, {});
  const [expired, setExpired] = useState<string>();
  useEffect(() => {
    if (!state.code) return;
    const timer = setTimeout(() => setExpired(state.code), 300_000);
    return () => clearTimeout(timer);
  }, [state.code]);
  const text = (zh: string, en: string) => locale === "zh" ? zh : en;
  const name = aiProviderName(agent);
  const active = enabled && provider === agent;
  usePending(pending, setBusy);

  return <form action={action} className="ai-mode-form">
    <input name="locale" type="hidden" value={locale} />
    <input name="provider" type="hidden" value={agent} />
    <div className="agent-guide">
      <h3><Laptop size={18} aria-hidden />{active ? text("登录方式", "Sign-in method") : text("连接前准备", "Before connecting")}</h3>
      {agent === "codex" ? <p>{text("安装 ", "Install ")}<a href="https://developers.openai.com/codex/cli/" target="_blank" rel="noreferrer">Codex CLI</a>{text("，运行 ", " and run ")}<code>codex login</code>{text("，选择 ChatGPT 登录。", " using ChatGPT.")}</p>
        : <p>{text("安装 ", "Install ")}<a href="https://www.codebuddy.cn/docs/cli/cli-reference" target="_blank" rel="noreferrer">WorkBuddy Code</a>{text("，运行 ", " and run ")}<code>codebuddy</code>{text(" 并登录。", " and sign in.")}</p>}
      {cloudDeployment ? <>
        <p>{text("在本机 JobPilot 项目目录运行以下命令，输入一次性配对码，保持终端运行。", "Run this in your local JobPilot project, enter the one-time code and keep the terminal open.")}</p>
        <code>npm run agent:bridge -- {agent}</code>
        <div className="agent-pair">
          <button className="button button-secondary" name="intent" value="pair" disabled={pending} type="submit">{text("生成配对码", "Get pairing code")}</button>
          <small>{text("5 分钟有效。生成新码会断开之前的 Agent。", "Valid for 5 minutes. A new code disconnects any previous agent.")}</small>
        </div>
        {state.code && state.code === expired ? <p role="status">{text("配对码已过期，请重新生成。", "Code expired. Get a new pairing code.")}</p> : state.code ? <output className="agent-code"><code>{state.code}</code>{text("仅在自己的终端输入，请勿分享。", "Enter only in your own terminal. Keep this private.")}</output> : null}
      </> : null}
    </div>
    <p className="provider-update-note">{text(
      "连接测试可能消耗少量额度。简历、岗位和助手任务会按需发给所选 Agent。自动联网找岗需切回 API 模式。",
      "Connecting sends a small test that may use plan credits. Resume, job and assistant tasks send relevant content to the selected agent. Usage follows your signed-in account. Automatic web discovery requires API mode.",
    )}</p>
    {!pending && state.error ? <p className="form-error" role="alert">{state.error}</p> : null}
    {!pending && state.success ? <p className="form-success" role="status">{state.success}</p> : null}
    <div className="settings-form-footer">
      <p>{text("使用登录账号的额度，不会自动改用付费 API。", "Uses your signed-in account. No automatic fallback to a paid API.")}</p>
      <div>{active || state.code ? <button className="button button-secondary" name="intent" value="disconnect" disabled={pending} type="submit"><Unplug size={16} />{text("断开", "Disconnect")}</button> : null}
        <button className="button button-primary" disabled={pending} name="intent" value="connect" type="submit"><Plug size={16} />
          {pending ? text("处理中…", "Working…") : active ? text("重新连接", "Reconnect") : text("连接并启用 ", "Connect & enable ") + name}
        </button>
      </div>
    </div>
  </form>;
}
