// 服务商登记表（界面 + 后端共用）：名字、装哪条命令、怎么登录。
// 原则：只登记真有其物的 CLI；没装就显示"未下载"；安装/登录命令只写确定能跑的。
import type { ProviderCliSpec, ProviderId } from './types.js';

export interface ProviderMeta {
  id: ProviderId;
  name: string;
  /** 附注（CLI 名） */
  cliName?: string;
  /** 国内 / 国外，只影响分组顺序 */
  group: 'cn' | 'intl';
  desc?: string;
  /** 安装命令（能确定才写） */
  install?: string;
  /** 登录命令（能确定才写） */
  login?: string;
  /** 通用 CLI 驱动参数（没有 = 用专属驱动） */
  plain?: ProviderCliSpec;
  /** 运行是否已接入 */
  runImplemented: boolean;
  /** 明确不可用的原因（有值就不出现在"可选驱动"里，也不给登录按钮） */
  unusable?: string;
}

export const PROVIDERS: ProviderMeta[] = [
  // ===== 国内 / 已验证 =====
  { id: 'direct', name: '内置 agent（OpenAI 兼容接口）', group: 'cn', desc: '任何 OpenAI 兼容的接口：填地址、密钥、模型名即可。', runImplemented: true },
  { id: 'local', name: '本地模型（Ollama / LM Studio）', group: 'cn', desc: '模型服务跑在这台电脑或同一局域网的另一台机器上都行，OpenAI 兼容、不需要密钥。', runImplemented: true },
  { id: 'qwenwork', name: '千问办公（内置 Qoder CLI）', cliName: 'qoderclicn', group: 'cn', desc: '千问办公自带的 Qoder CLI，参数与 Claude Code 一致。', login: 'qoderclicn login', runImplemented: true, unusable: 'CLI 能登录，但它连的 Qoder 账号查不到可用模型（和千问办公桌面版的账号不是同一个）' },
  { id: 'workbuddy', name: 'WorkBuddy（内置 CodeBuddy CLI）', cliName: 'codebuddy', group: 'cn', desc: 'WorkBuddy 自带的 CodeBuddy CLI。', login: 'open-app', runImplemented: true, unusable: '这个 CLI 是精简版：没有交互界面、没有 login 命令、Web UI 未构建，登录不了，暂不能当驱动' },
  {
    id: 'trae', name: 'Trae（需官方 TRAE CLI）', cliName: 'traecli', group: 'cn',
    desc: 'IDE 自带的 trae-cn 只能编辑，跑 agent 要另装官方 TRAE CLI。本机 0.219.0 实测是 public 构建，装完点「去登录」走 traecli login。',
    install: 'powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://trae.cn/trae-cli/install_v2.ps1 | iex"',
    login: 'traecli login',
    runImplemented: true,
  },

  // ===== 国外 / 已验证跑通 =====
  { id: 'claude-cli', name: 'Claude', cliName: 'Claude Code', group: 'intl', desc: 'Anthropic 官方 CLI，-p 非交互 + stream-json。登录：启动后在界面里输入 /login。', install: 'npm install -g @anthropic-ai/claude-code', login: 'claude', runImplemented: true },
  { id: 'codex-app-server', name: 'ChatGPT', cliName: 'Codex CLI', group: 'intl', desc: 'OpenAI 官方 Codex，走 app-server 协议。', install: 'npm install -g @openai/codex', login: 'codex login', runImplemented: true },
  { id: 'opencode', name: 'OpenCode', cliName: 'opencode', group: 'intl', desc: '开源 CLI，可接免费模型。', login: 'opencode auth login', runImplemented: true },

  // ===== 国外 / 只登记到能装、能探测 =====
  {
    id: 'gemini', name: 'Gemini', cliName: 'gemini', group: 'intl',
    desc: 'Google 官方 Gemini CLI。运行参数按 gemini -p 写，未真机验证。',
    install: 'npm install -g @google/gemini-cli', login: 'gemini',
    plain: { command: 'gemini', versionArgs: ['--version'], promptFlag: '-p', modelFlag: '-m', loginHint: 'Gemini 未登录：在终端运行 gemini，按提示用 Google 账号登录。', noRun: true },
    runImplemented: false,
  },
  {
    id: 'grok', name: 'Grok', cliName: 'grok', group: 'intl',
    desc: 'xAI 的 Grok CLI。这台机器上没验证过命令名，装了才能确认。',
    plain: { command: 'grok', versionArgs: ['--version'], promptFlag: '-p', modelFlag: '--model', loginHint: 'Grok 未登录：运行 grok login，或设置 XAI_API_KEY。', noRun: true },
    runImplemented: false,
  },
  {
    id: 'cursor', name: 'Cursor', cliName: 'cursor-agent', group: 'intl',
    desc: 'Cursor 的命令行 agent。装法以 Cursor 官网为准，这里不写死。',
    plain: { command: 'cursor-agent', versionArgs: ['--version'], promptFlag: '-p', modelFlag: '--model', loginHint: 'Cursor 未登录：运行 cursor-agent login。', noRun: true },
    runImplemented: false,
  },
  {
    id: 'copilot', name: 'Copilot', cliName: 'copilot', group: 'intl',
    desc: 'GitHub Copilot CLI。需要 Copilot 订阅。',
    install: 'npm install -g @github/copilot', login: 'copilot',
    plain: { command: 'copilot', versionArgs: ['--version'], promptFlag: '-p', loginHint: 'Copilot 未登录：运行 copilot，按提示登录。', noRun: true },
    runImplemented: false,
  },
  {
    id: 'cline', name: 'Cline', cliName: 'cline', group: 'intl',
    desc: 'Cline 的命令行版本。',
    plain: { command: 'cline', versionArgs: ['--version'], promptFlag: '-p', loginHint: 'Cline 未登录：运行 cline 登录，或设置 CLINE_API_KEY。', noRun: true },
    runImplemented: false,
  },
  {
    id: 'kimi', name: 'Kimi', cliName: 'kimi', group: 'intl',
    desc: '月之暗面的 Kimi CLI（命令名以官方为准）。',
    plain: { command: 'kimi', versionArgs: ['--version'], promptFlag: '-p', loginHint: 'Kimi 未登录：运行 kimi 按提示登录。', noRun: true },
    runImplemented: false,
  },
  {
    id: 'devin', name: 'Devin', cliName: 'devin', group: 'intl',
    desc: 'Cognition 的 Devin CLI。',
    plain: { command: 'devin', versionArgs: ['--version'], promptFlag: '-p', loginHint: 'Devin 未登录：运行 devin login。', noRun: true },
    runImplemented: false,
  },
  {
    id: 'mistral', name: 'Mistral', cliName: 'mistral', group: 'intl',
    desc: 'Mistral 的 CLI。',
    plain: { command: 'mistral', versionArgs: ['--version'], promptFlag: '-p', loginHint: 'Mistral 未登录：运行 mistral login。', noRun: true },
    runImplemented: false,
  },
  {
    id: 'pi', name: 'Pi', cliName: 'pi', group: 'intl',
    desc: 'Pi 的 CLI。',
    plain: { command: 'pi', versionArgs: ['--version'], promptFlag: '-p', loginHint: 'Pi 未登录：运行 pi login。', noRun: true },
    runImplemented: false,
  },
  {
    id: 'muse', name: 'Muse', cliName: 'muse', group: 'intl',
    desc: 'Muse 的 CLI。',
    plain: { command: 'muse', versionArgs: ['--version'], promptFlag: '-p', loginHint: 'Muse 未登录：运行 muse login。', noRun: true },
    runImplemented: false,
  },
  {
    id: 'inception', name: 'Inception', cliName: 'inception', group: 'intl',
    desc: 'Inception 的 CLI。',
    plain: { command: 'inception', versionArgs: ['--version'], promptFlag: '-p', loginHint: 'Inception 未登录：运行 inception login。', noRun: true },
    runImplemented: false,
  },
  {
    id: 'deepseek', name: 'DeepSeek', cliName: 'deepseek', group: 'intl',
    desc: 'DeepSeek 的 CLI（也可以直接用「内置 agent」填 DeepSeek 的接口）。',
    plain: { command: 'deepseek', versionArgs: ['--version'], promptFlag: '-p', loginHint: 'DeepSeek 未登录：运行 deepseek login，或设置 DEEPSEEK_API_KEY。', noRun: true },
    runImplemented: false,
  },
  {
    id: 'openrouter', name: 'OpenRouter', cliName: 'openrouter', group: 'intl',
    desc: 'OpenRouter 的 CLI；也可以直接用「内置 agent」填 OpenRouter 的接口地址。',
    plain: { command: 'openrouter', versionArgs: ['--version'], promptFlag: '-p', loginHint: 'OpenRouter 未登录：设置 OPENROUTER_API_KEY。', noRun: true },
    runImplemented: false,
  },
  {
    id: 'hermes', name: 'Hermes', cliName: 'hermes', group: 'intl',
    desc: 'Hermes 的 CLI。',
    plain: { command: 'hermes', versionArgs: ['--version'], promptFlag: '-p', loginHint: 'Hermes 未登录：运行 hermes login。', noRun: true },
    runImplemented: false,
  },
];

export const META_BY_ID = new Map<ProviderId, ProviderMeta>(PROVIDERS.map((p) => [p.id, p]));

export function providerMeta(id: ProviderId): ProviderMeta | undefined {
  return META_BY_ID.get(id);
}

/** 界面展示顺序 */
export const PROVIDER_ORDER: ProviderId[] = PROVIDERS.map((p) => p.id);