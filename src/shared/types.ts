// 进程边界契约：无 Node / Electron / Solid 依赖，main、preload、renderer、backend 共用。
// 这里定义的是"数据长什么样"，不包含任何业务规则。

export type ProviderId =
  | 'direct'
  /** 本机模型服务（Ollama / LM Studio）：OpenAI 兼容、没有密钥；模型与地址取自保存的本机接口 */
  | 'local'
  | 'claude-cli'
  | 'codex-app-server'
  | 'opencode'
  | 'workbuddy'
  | 'qwenwork'
  | 'trae'
  /** 下面是各家官方 CLI：能探测装没装、能起非交互对话；参数按各家 --help 写，没逐个真机验证过 */
  | 'grok'
  | 'gemini'
  | 'cursor'
  | 'cline'
  | 'kimi'
  | 'devin'
  | 'copilot'
  | 'mistral'
  | 'pi'
  | 'muse'
  | 'inception'
  | 'deepseek'
  | 'openrouter'
  | 'hermes';

/** 权限三档：仅工作区（只能写工作区与共享目录）/ 先询问（每个命令与越界改动都要批）/ 全权（自动批准） */
export type AccessLevel = 'workspace' | 'ask' | 'full';

export interface AgentConfig {
  id: string;
  name: string;
  title?: string;
  /** 实体类型：助手（用模型接口） / Bot（用 CLI 工具干活）；老数据没有这个字段，按助手算 */
  kind?: 'assistant' | 'bot';
  /** 给队友与老板看的简介 */
  description?: string;
  /** 系统指令（这个队友的岗位说明与规矩） */
  instructions?: string;
  provider: ProviderId;
  model: string;
  /** 这个助手用哪条内置接口（directProfiles 的 id）。空 = 跟随当前启用的接口 */
  profileId?: string;
  /** 这个助手的上下文预算覆盖（每轮装进模型的对话历史字数上限）。空 = 跟全局设置 */
  contextBudgetChars?: number;
  /** 这个助手的聊天记录压缩触发线覆盖（字数）。空 = 跟全局设置 */
  compactTriggerChars?: number;
  /** 每段工具步数上限覆盖（一轮最多几轮工具调用）。空 = 跟全局设置（默认 24） */
  maxToolRounds?: number;
  /** 跑满步数被掐停后自动发「继续」接着干。默认关 */
  autoContinue?: boolean;
  reasoningEffort?: string;
  access: AccessLevel;
  /** 工作区目录（agent 的 cwd 与默认可写根） */
  workspacePath: string;
  /** 额外允许读写的目录 */
  additionalFolders: string[];
  /** 是否允许本地脚本（自动化 API）给它发消息、代答问题、批普通审批 */
  allowAutomation: boolean;
  /** 置顶（排在列表最前） */
  pinned?: boolean;
  /** 静音（不显示待处理角标） */
  muted?: boolean;
  /** 隐藏（收在"已隐藏"里，可恢复） */
  hidden?: boolean;
  /** 手动标为未读 */
  unread?: boolean;
  /** 所属分组；null/空 = 未分组 */
  groupId?: string | null;
  /** 这个助手已加入的插件 id（工作区 plugins/ 下各有一份副本）；undefined = 旧助手，沿用全局启用 */
  plugins?: string[];
  createdAt: string;
  updatedAt: string;
}

export type AgentStatus = 'idle' | 'working' | 'waiting';

export interface AgentView extends AgentConfig {
  status: AgentStatus;
  queueLength: number;
  pendingCount: number;
  paused: boolean;
  /** 最后一条回答的预览 */
  lastPreview?: string;
}

export type AuthorKind = 'user' | 'agent' | 'system' | 'automation';

export interface AttachmentMeta {
  id: string;
  name: string;
  relativePath: string;
  size: number;
  sha256: string;
  mimeType?: string;
}

export interface Message {
  id: string;
  agentId: string;
  threadId?: string;
  author: AuthorKind;
  senderAgentId?: string;
  text: string;
  at: string;
  replyToMessageId?: string;
  clientMessageId?: string;
  expectsReply?: boolean;
  attachments?: AttachmentMeta[];
  /** 老板插队发的：不触发上下文压缩（插队本来就急，压缩会拖慢一轮，也容易把刚说的话压掉） */
  front?: boolean;
}

/** 助手之间的一条沟通（给「沟通记录」页看）：谁是发送者、谁收到的、说了什么 */
export interface TeamMessageView {
  id: string;
  at: string;
  fromId: string;
  fromName: string;
  toId: string;
  toName: string;
  text: string;
  threadId?: string;
}

export type DeliveryStatus = 'queued' | 'starting' | 'running' | 'completed' | 'failed' | 'interrupted' | 'cancelled';
export interface Delivery {
  id: string;
  agentId: string;
  messageId: string;
  status: DeliveryStatus;
  position: number | null;
  turnId?: string;
  error?: string;
  /** 回合结束时 agent 的最后一条回答 */
  answer: string | null;
  createdAt: string;
  updatedAt: string;
}

export type TurnStatus = 'running' | 'completed' | 'failed' | 'interrupted';

/** 派活（assignment）：任务级的"谁该交什么、交到哪一步"，状态由系统按回合自动推进，模型不能自己写 */
export type AssignmentStatus = 'todo' | 'doing' | 'selfcheck' | 'review' | 'accepted' | 'rejected' | 'cancelled';

export interface Assignment {
  id: string;
  /** 对应的任务（频道）；派活时没指定就没有 */
  taskId?: string;
  /** 派活的人（通常是主助手） */
  assignerId: string;
  /** 干活的人 */
  assigneeId: string;
  title: string;
  /** 要什么 + 验收标准 */
  spec: string;
  status: AssignmentStatus;
  /** 当前对应的投递：状态跟着它自动走 */
  deliveryId?: string;
  /** 交付证据（谁在什么时候交的） */
  evidence?: string;
  /** 打回原因 / 备注 */
  note?: string;
  createdAt: string;
  updatedAt: string;
}

/** 任务隔离副本（git worktree）：一个任务一份，任务里的助手都在里面改，主仓库不动 */
export interface TaskWorktree {
  taskId: string;
  /** 主仓库根目录 */
  repo: string;
  /** 隔离副本目录 */
  path: string;
  branch: string;
  createdAt: string;
}

export interface TaskWorktreeStatus {
  items: TaskWorktree[];
  /** 建不了隔离副本的文件夹及原因（不是 git 仓库等），如实列出来，不假装成功 */
  skipped: Array<{ folder: string; reason: string }>;
  /** 上一次操作失败的原因 */
  error?: string;
}

/** 改动里的一行：ctx = 上下文，add = 新增，del = 删除 */
export interface DiffLine {
  kind: 'ctx' | 'add' | 'del';
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export type DiffFileStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'binary';

export interface DiffFile {
  path: string;
  status: DiffFileStatus;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  /** 改动太大被截断（只显示前面一部分） */
  truncated?: boolean;
}

export interface TaskDiff {
  taskId: string;
  repo: string;
  worktree: string;
  branch: string;
  files: DiffFile[];
  additions: number;
  deletions: number;
  error?: string;
}

export type LearnCandidateStatus = 'pending' | 'accepted' | 'ignored';

/** 候选规则：从老板的纠正/打回原因里提炼出来，等老板逐条确认后才写进长期记忆 */
export interface LearnCandidate {
  id: string;
  agentId: string;
  /** 提炼后的规则正文（采纳后原样追加到 MEMORY.md） */
  text: string;
  /** 原始那句话（可追溯，别让老板凭空相信） */
  quote: string;
  /** 来源类型，例如「验收打回」「老板纠偏」 */
  source: string;
  /** 来源定位：会话/任务/投递 id */
  sourceRef: string;
  status: LearnCandidateStatus;
  createdAt: string;
  decidedAt?: string;
}

/** 某一行上的批注：确认后整批回传给执行者 */
export interface DiffNote {
  id: string;
  taskId: string;
  repo: string;
  file: string;
  /** old = 删掉的那一侧，new = 新增/保留的那一侧 */
  side: 'old' | 'new';
  line: number;
  /** 那一行的原始内容（回传时带上，助手不用猜） */
  lineText: string;
  body: string;
  author: string;
  status: 'open' | 'sent';
  createdAt: string;
}

export interface Turn {
  id: string;
  threadId: string;
  agentId: string;
  status: TurnStatus;
  startedAt: string;
  endedAt?: string;
  answer?: string;
  error?: string;
}

export type ApprovalKind = 'command' | 'file-change' | 'permissions' | 'publish';

/** 建助手时让老板选接口/模型（弹窗里的表单） */
export interface AgentSetupChoice {
  /** 已保存的接口（可切） */
  profiles: Array<{ id: string; name: string; model: string }>;
  defaultProfile: string;
  defaultModel: string;
}

/** 老板在弹窗里选的结果 */
export interface AgentSetupValues {
  profile: string;
  model: string;
  /** 选「新建接口」时填的 */
  newBaseUrl?: string;
  newApiKey?: string;
}

export interface ApprovalRequest {
  requestId: string;
  agentId: string;
  turnId: string;
  kind: ApprovalKind;
  command?: string;
  cwd?: string;
  path?: string;
  reason: string;
  /** 只有所有者（老板）能批；本地脚本不能代批 */
  ownerOnly: boolean;
  /** 建助手时的选择表单（没这个就是普通的是/否） */
  setup?: AgentSetupChoice;
  at: string;
}

export interface Question {
  id: string;
  header?: string;
  question: string;
  /** null = 自由文本 */
  options?: { label: string; description?: string }[] | null;
  multi?: boolean;
  recommended?: string;
}

export interface PromptRequest {
  requestId: string;
  agentId: string;
  turnId: string;
  questions: Question[];
  ownerOnly: boolean;
  at: string;
}

export type PendingItem =
  | ({ type: 'approval' } & ApprovalRequest)
  | ({ type: 'prompt' } & PromptRequest);

export interface TransferManifest {
  version: 1;
  kind: 'message-transfer' | 'generated';
  id: string;
  messageId?: string;
  senderAgentId?: string;
  recipientAgentIds?: string[];
  createdAt: string;
  attachments: AttachmentMeta[];
}

export interface ChatItem {
  id: string;
  kind: 'message' | 'tool' | 'approval' | 'prompt' | 'error' | 'system' | 'thinking';
  turnId?: string;
  author?: AuthorKind;
  senderAgentId?: string;
  text?: string;
  at: string;
  /** 后端每次修改这条目的时间戳：快照与实时事件赛跑时，同一个 id 谁新听谁（0.3.21） */
  updatedAt?: string;
  attachments?: AttachmentMeta[];
  // tool
  toolName?: string;
  toolSummary?: string;
  toolOk?: boolean;
  // thinking: 模型的内部思考过程 / reasoning
  thinkingDone?: boolean;
  // 流式正文段被工具/思考打断后封口；再来的正文开新段（Trae 式按时间交织）
  sealed?: boolean;
  // todo_write 的清单快照（渲染成 Trae 式待办行）
  todos?: TodoRow[];
  // pending
  pending?: PendingItem;
}

/** todo_write 里的一项待办 */
export interface TodoRow {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

// ===== provider 适配器契约 =====
export interface TurnInput {
  turnId: string;
  threadId: string;
  agent: AgentConfig;
  text: string;
  /** 单回合覆盖：这个助手自己的每段步数上限（空 = 用全局 maxToolRounds） */
  maxToolRounds?: number;
  /** 之前消息的摘要，用于新开会话时的交接 */
  history: Array<{ role: 'user' | 'assistant'; text: string; attachments?: AttachmentMeta[] }>;
  resumeSessionId?: string;
  signal: AbortSignal;
  /** 本条用户消息携带的附件（图片、PDF 等） */
  attachments?: AttachmentMeta[];
  /**
   * 这一轮的实际工作目录（任务隔离副本）。只影响命令/文件工具和提示词里的"工作目录"，
   * 不影响助手自己的记忆、技能、知识库（那些始终在 agent.workspacePath）。
   */
  cwd?: string;
}

export type ProviderEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'text-delta'; delta: string }
  | { type: 'reasoning-delta'; delta: string }
  | { type: 'tool-started'; toolCallId: string; name: string; summary: string; todos?: TodoRow[] }
  | { type: 'tool-completed'; toolCallId: string; ok: boolean; summary: string; todos?: TodoRow[] }
  | { type: 'usage'; inputTokens: number; outputTokens: number };

export interface ProviderHost {
  /** 适配器把需要人决定的事交给宿主；宿主按权限策略自动放行或挂起等老板 */
  requestApproval(req: Omit<ApprovalRequest, 'requestId' | 'at'>, onChoice?: (v: AgentSetupValues) => void): Promise<'accept' | 'decline'>;
  requestInput(req: { questions: Question[]; ownerOnly: boolean }): Promise<Record<string, string[]> | null>;
  /** agent 给别的 agent 发消息（进对方队列）；priority=high 时插到队首 */
  sendMessage(toAgentId: string, text: string, expectsReply: boolean, opts?: { priority?: 'high' }): Promise<void>;
  /** 立刻打断某个正在跑回合的助手（紧急改方向用）；没在跑返回 false */
  interruptAgent(agentId: string): boolean;
  /** 开一个子任务线程（同一个 agent，独立上下文，排在其队列之后） */
  spawnThread(title: string, firstMessage: string): Promise<{ threadId: string }>;
  /** 本轮所属的投递 ID（供 ask_owner 之类的幂等记录） */
  deliveryId?: string;
}

// ===== 服务商（驱动） =====
/** 通用 CLI 驱动的参数说明（界面与后端共用） */
export interface ProviderCliSpec {
  /** PATH 里的可执行名 */
  command: string;
  /** 查版本用（多数是 --version） */
  versionArgs: string[];
  /** 传提示词的前置参数，例如 -p */
  promptFlag: string;
  modelFlag?: string;
  extraArgs?: string[];
  /** 登录方式（给老板看的一句话） */
  loginHint: string;
  /** 只登记、不驱动 */
  noRun?: boolean;
}

export interface ProviderAdapter {
  readonly id: ProviderId;
  /** 探测可用性：命令在不在、端点通不通。不猜，返回事实与原因。 */
  probe(): Promise<{ available: boolean; reason?: string }>;
  /** 跑一轮：返回这一轮的最终回答与（新的）provider 会话 ID */
  runTurn(input: TurnInput, host: ProviderHost, onEvent: (e: ProviderEvent) => void): Promise<{ answer: string; sessionId?: string; interrupted?: boolean; stepsExhausted?: boolean; roundsUsed?: number }>;
  interrupt?(threadId: string): void;
  release?(threadId: string): void;
}

// ===== 线程（一个 agent 可有多个对话；子任务线程由 agent 自己开） =====
export interface Thread {
  id: string;
  agentId: string;
  title: string;
  /** 由哪个回合派生（子任务线程） */
  parentTurnId?: string;
  createdAt: string;
}

// ===== 定时例程 =====
export interface Routine {
  id: string;
  agentId: string;
  name: string;
  prompt: string;
  cron: string;
  enabled: boolean;
  createdAt: string;
  /** 每次运行开一个新对话（不污染主对话） */
  isolated?: boolean;
  lastRunAt?: string;
  lastStatus?: string;
  lastError?: string;
  nextRunAt?: string;
}

/** 一次运行记录（日程里的一格卡片） */
export interface RoutineRun {
  id: string;
  routineId: string;
  agentId: string;
  /** 计划时间 */
  scheduledFor: string;
  status: 'scheduled' | 'queued' | 'running' | 'succeeded' | 'failed' | 'interrupted';
  /** 运行结束后助手回答的摘要（"每次运行都会留下一条备注"） */
  summary?: string;
  error?: string;
}

export interface RoutineCalendar {
  routines: Routine[];
  runs: RoutineRun[];
}

// ===== 技能与记忆 =====
export interface SkillSummary {
  name: string;
  description: string;
}
export interface SkillFile extends SkillSummary {
  content: string;
  path: string;
}

// ===== 模型目录与登录状态 =====
export interface ProviderStatus {
  id: ProviderId;
  installed: boolean;
  version?: string;
  reason?: string;
  /** 登录/凭据状态：unknown = 没法探测 */
  login: 'ok' | 'required' | 'unknown';
  loginDetail?: string;
  models: Array<{ id: string; label?: string; isDefault?: boolean }>;
  modelsReason?: string;
}

// ===== 全局设置 =====
export interface Settings {
  /** 界面语言 */
  locale: 'zh-CN' | 'en';
  /** 当前生效的内置接口（= directProfiles 里 active 的那条的三个字段镜像） */
  directBaseUrl: string;
  directApiKey: string;
  directModel: string;
  /** 新建 agent 的默认 provider / model */
  defaultProvider: ProviderId;
  defaultModel: string;
  /** 内置 agent 单轮最多工具调用次数（防失控） */
  maxToolRounds: number;
  /** 没进任务的助手/Bot 也用独立会话沙箱（git worktree）；默认开，老数据没有这个字段按开算 */
  sessionSandbox?: boolean;
  /** 单条命令超时（毫秒） */
  commandTimeoutMs: number;
  /**
   * 出网代理：system=跟随系统代理（默认，Clash/v2rayN 的系统代理模式靠它），off=直连，
   * custom=用 proxyUrl。本机与内网地址一律直连。
   */
  proxyMode?: 'system' | 'off' | 'custom';
  /** proxyMode=custom 时的代理地址，例如 http://127.0.0.1:7890 */
  proxyUrl?: string;
  /** 模型调用"多久没有新内容"就判定卡死（毫秒）。默认 120000 */
  modelIdleTimeoutMs?: number;
  /** 模型调用总时长上限（毫秒）。默认 1800000（30 分钟） */
  modelTotalTimeoutMs?: number;
  /** 每轮塞给模型的原始历史预算（字数）。默认 32000；长任务可调高，越大越全也越费钱 */
  contextBudgetChars: number;
  /** 聊天记录压缩触发线（字数）：超过就把更早的对话压成要点，只留最近若干条原文。默认 60000 */
  compactTriggerChars: number;
  /** 本机自动化 API（仅 127.0.0.1 + 令牌）。默认关闭。 */
  automationEnabled: boolean;
  automationPort: number;
  /** 旧 bot（含 src/orchestrator.js）的根目录；打包版必须填，开发版自动推断 */
  legacyBotRoot: string;
  /** 已启用的插件 id */
  enabledPlugins: string[];
  /** 插件市场地址（服务器端索引 + 插件包）；空 = 只用本地插件 */
  pluginMarketUrl: string;
  /** 桌面通知（助手需要你处理时弹系统通知） */
  desktopNotifications: boolean;
  /** 通知里显示消息预览 */
  notificationPreview: boolean;
  /** 主题 */
  theme: 'dark' | 'light' | 'system';
  /** 标志颜色（左侧图标条上的 B） */
  logoColor: string;
  /** 自己的消息气泡颜色 */
  bubbleColor: string;
  /** 其他模型服务器地址（OpenAI 兼容，例如 http://192.168.1.20:11434/v1） */
  modelServers: string[];
  /** 助手可执行文件所在的其他文件夹（会被加到探测/启动的 PATH 前面） */
  agentFolders: string[];
  /** 启动时顺手扫一下本机的 Ollama / LM Studio */
  localDetection: boolean;
  /** 自定义助手（命令行） */
  customAssistants: CustomAssistant[];
  /** 首次引导是否已完成（跟着数据目录走：删了数据目录就会重新引导） */
  onboarded: boolean;
  /** 多个内置接口 */
  directProfiles: DirectProfile[];
  /** 当前用哪一条 */
  activeDirectProfile: string;
  /** 老板给每条接口填的总额度（tokens）；用来算「还剩多少」，不是服务商官方数据 */
  usageQuotas: Record<string, number>;
}

/** 一个「内置接口」配置（可以存多个，切着用） */
export interface DirectProfile {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

/** 知识库条目（每个助手独立） */
export interface KbEntry {
  id: string;
  title: string;
  body: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  hits: number;
  lastHitAt?: string;
}

/** 自定义助手：老板自己填命令行，能用 {prompt} 占位 */
export interface CustomAssistant {
  id: string;
  name: string;
  /** 完整命令行；含 {prompt} 时代入提示词，否则把提示词追加到末尾 */
  command: string;
  /** cli = 普通命令行（读标准输出）；acp = Agent Client Protocol（走 JSON-RPC 握手） */
  kind: 'cli' | 'acp';
}

/** ACP 注册表里的一条 */
export interface AcpAgent {
  id: string;
  name: string;
  version: string;
  description: string;
  website?: string;
  /** 可直接跑的命令（npx -y 包名） */
  command: string;
}

/** 个人中心（本机的，不是云账号） */
export interface ProfileInfo {
  user: string;
  host: string;
  platform: string;
  version: string;
  dataDir: string;
  counts: { agents: number; threads: number; messages: number; channels: number; routines: number; plugins: number };
  automation: { enabled: boolean; port: number };
  storageBytes: number;
}

// ===== Token 用量与模型余额 =====
export interface UsageBucket {
  inputTokens: number;
  outputTokens: number;
  turns: number;
}

export interface AgentUsageRow extends UsageBucket {
  agentId: string;
  agentName: string;
  provider: string;
  model: string;
  lastAt?: string;
}

export interface ModelUsageRow extends UsageBucket {
  provider: string;
  model: string;
}

export interface DayUsageRow extends UsageBucket {
  /** YYYY-MM-DD（本机时区） */
  day: string;
}

export interface UsageOverview {
  total: UsageBucket;
  today: UsageBucket;
  month: UsageBucket;
  byAgent: AgentUsageRow[];
  byModel: ModelUsageRow[];
  byDay: DayUsageRow[];
  /** 哪些驱动真的会回报 token（给界面写说明，不骗人） */
  reportingProviders: string[];
}

export interface ModelQuotaView {
  profileId: string;
  name: string;
  model: string;
  /** official = 接口官方余额；manual = 老板自填额度推算；none = 两样都没有 */
  kind: 'official' | 'manual' | 'none';
  /** 官方余额的币种（接口返回什么就显示什么） */
  currency?: string;
  /** 官方余额 */
  balance?: number;
  /** 老板填的总额度（tokens） */
  limitTokens?: number;
  /** 本机记录的这一条接口已用（tokens） */
  usedTokens: number;
  note?: string;
  error?: string;
}

/** 本机模型服务探测结果 */
export interface LocalModelServer {
  kind: 'ollama' | 'lmstudio' | 'other';
  url: string;
  reachable: boolean;
  models: string[];
  error?: string;
}

export const DEFAULT_SETTINGS: Settings = {
  locale: 'zh-CN',
  directBaseUrl: '',
  directApiKey: '',
  directModel: '',
  defaultProvider: 'direct',
  defaultModel: '',
  maxToolRounds: 24,
  commandTimeoutMs: 120_000,
  proxyMode: 'system',
  proxyUrl: '',
  modelIdleTimeoutMs: 120_000,
  modelTotalTimeoutMs: 1_800_000,
  /** 每轮塞给模型的原始历史预算（字数）：默认 32k，长任务可调高，越高质量越全但越费钱 */
  contextBudgetChars: 32_000,
  compactTriggerChars: 60_000,
  automationEnabled: false,
  automationPort: 47321,
  legacyBotRoot: '',
  enabledPlugins: [],
  pluginMarketUrl: '',
  desktopNotifications: true,
  notificationPreview: true,
  theme: 'dark',
  logoColor: '#8b6cf6',
  bubbleColor: '#8b6cf6',
  modelServers: [],
  agentFolders: [],
  localDetection: true,
  customAssistants: [],
  onboarded: false,
  directProfiles: [],
  activeDirectProfile: '',
  usageQuotas: {},
};

// ===== 界面 ↔ 主进程 的调用契约（preload 暴露 window.studio） =====
export interface SendMessageInput {
  recipientAgentIds: string[];
  threadId?: string;
  text: string;
  expectsReply?: boolean;
  replyToMessageId?: string;
  /** 附件的本地绝对路径数组，后端会复制进共享目录并做 sha256 校验 */
  attachments?: string[];
}
export interface PendingResponse {
  decision?: 'accept' | 'decline';
  answers?: Record<string, string[]>;
  skip?: boolean;
  /** 建助手时选的接口/模型 */
  setup?: AgentSetupValues;
}
export type PipelineDecision = 'yes' | 'no';

export type IpcResult<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

export interface StudioApi {
  call<T = unknown>(method: ApiMethod, args?: unknown[]): Promise<IpcResult<T>>;
  /** 系统"选择文件夹"对话框；取消返回 null */
  pickFolder(): Promise<IpcResult<string | null>>;
  /** 系统"选择文件"对话框；默认允许图片 + 多文件；取消返回空数组 */
  pickFiles(filters?: { name: string; extensions: string[] }[]): Promise<IpcResult<string[]>>;
  /** 读图片为 data URL（预览用）；非图片或未授权返回 null */
  readFileData(p: string): Promise<IpcResult<{ dataUrl: string; size: number } | null>>;
  /** 把粘贴板里的图片/文件落到临时目录，返回真实路径（截图这类没有路径的走这里） */
  savePaste(name: string, base64: string): Promise<IpcResult<string>>;
  /** 把图片写进系统剪贴板（复制附件时用）；非图片返回原因 */
  copyImage(p: string): Promise<IpcResult<null>>;
  /** 拖拽文件的真实路径 */
  filePath(file: File): string;
  /** 用系统默认程序打开文件 */
  openPath(p: string): Promise<IpcResult<null>>;
  /** 在文件管理器里定位 */
  revealPath(p: string): Promise<IpcResult<null>>;
  /** 在独立窗口打开某个助手的对话 */
  openAgentWindow(agentId: string): Promise<IpcResult<null>>;
  /** 服务商动作（登录/安装）：主进程自己向后端取命令并开终端，渲染进程不传命令 */
  providerAction(providerId: string, action: 'login' | 'install'): Promise<IpcResult<{ opened: boolean; note?: string }>>;
  /** 发一条系统通知（测试用） */
  testNotification(): Promise<IpcResult<null>>;
  /** 助手发来的浏览器指令；返回取消订阅函数 */
  onBrowserCommand(cb: (cmd: { id: string; op: string; args: Record<string, unknown>; agentId?: string }) => void): () => void;
  /** 数据目录信息（路径、占用） */
  dataInfo(): Promise<IpcResult<{ dir: string; sizeBytes: number; pointer: { dir: string; from?: string } | null }>>;
  /** 把数据目录换到别处（下次启动时复制过去） */
  dataMove(target: string): Promise<IpcResult<{ dir: string; restart: boolean }>>;
  /** 界面执行完浏览器指令后回传结果 */
  browserResult(payload: { id: string; ok: boolean; data?: unknown; error?: string }): void;
  onEvent(cb: (evt: StudioEvent) => void): () => void;
}

/** 界面可调用的方法清单：主进程白名单也从这里生成，避免两边漏同步 */
export const API_METHODS = [
  'agents.list',
  'agents.create',
  'agents.update',
  'agents.delete',
  'agents.workspace.change',
  'agents.memory.get',
  'agents.memory.set',
  'agents.skills.list',
  'agents.skills.read',
  'agents.skills.write',
  'agents.skills.delete',
  'threads.list',
  'threads.create',
  'threads.delete',
  'chat.items',
  'chat.send',
  'chat.interrupt',
  'chat.stopAll',
  'terminal.run',
  'queue.list',
  'queue.cancel',
  'queue.reorder',
  'queue.pause',
  'assignments.list',
  'pending.list',
  'pending.respond',
  'routines.list',
  'routines.save',
  'routines.delete',
  'routines.runNow',
  'routines.calendar',
  'routines.runs',
  'providers.probe',
  'providers.catalog',
  'providers.action',
  'providers.testDirect',
  'providers.testModel',
  'localModels.detect',
  'profile.get',
  'customAssistants.run',
  'acpRegistry.list',
  'kb.list',
  'kb.write',
  'kb.remove',
  'profiles.save',
  'profiles.activate',
  'profiles.remove',
  'profiles.models',
  'settings.get',
  'settings.set',
  'pipeline.status',
  'pipeline.start',
  'pipeline.continue',
  'pipeline.drill',
  'pipeline.tools',
  'plugins.list',
  'plugins.set',
  'plugins.skill',
  'plugins.reload',
  'plugins.agent.list',
  'plugins.agent.join',
  'plugins.agent.remove',
  'plugins.market.list',
  'plugins.market.install',
  'plugins.install',
  'plugins.dir',
  'plugins.tools',
  'plugins.tool.install',
  'templates.list',
  'templates.save',
  'templates.remove',
  'channels.list',
  'channels.create',
  'channels.update',
  'channels.delete',
  'channels.messages',
  'channels.send',
  'channels.clear',
  'channels.compress',
  'worktrees.list',
  'worktrees.ensure',
  'worktrees.remove',
  'worktrees.session',
  'worktrees.session.remove',
  'worktrees.session.merge',
  'tasks.diff',
  'diff.notes.list',
  'diff.notes.add',
  'diff.notes.remove',
  'diff.notes.send',
  'learn.list',
  'learn.accept',
  'learn.ignore',
  'library.list',
  'library.archive',
  'library.unarchive',
  'agents.duplicate',
  'agents.groups.list',
  'agents.groups.create',
  'agents.groups.rename',
  'agents.groups.delete',
  'workflows.list',
  'workflows.get',
  'workflows.create',
  'workflows.save',
  'workflows.delete',
  'workflows.run',
  'workflows.runs',
  'workflows.templates',
  'workflows.instantiate',
  'usage.overview',
  'usage.balance',
  'usage.quota.set',
  'team.messages',
] as const;

export type ApiMethod = (typeof API_METHODS)[number];

// ===== 推给界面的事件 =====
export type StudioEvent =
  | { type: 'agents-changed'; agents: AgentView[] }
  | { type: 'chat-item'; agentId: string; item: ChatItem }
  | { type: 'chat-item-updated'; agentId: string; item: ChatItem }
  | { type: 'deliveries-changed'; agentId: string; deliveries: Delivery[] }
  | { type: 'pending-changed'; agentId: string; pending: PendingItem[] }
  | { type: 'pipeline-changed' }
  | { type: 'plugins-changed'; plugins: PluginView[] }
  /** 插件依赖的工具：下载进度/装好/失败 */
  | { type: 'tools-changed'; tools: ToolStatusView[] }
  | { type: 'channels-changed'; channels: Channel[] }
  | { type: 'channel-message'; channelId: string; message: ChannelMessage }
  | { type: 'routines-changed'; agentId: string; routines: Routine[] }
  | { type: 'threads-changed'; agentId: string; threads: Thread[] }
  | { type: 'terminal-output'; agentId: string; runId: string; chunk: string; done: boolean }
  /** 工作流运行进度：逐节点开始/结束，最后一条带完整 run */
  | { type: 'workflow-run'; workflowId: string; runId: string; event: 'node-start' | 'node-end' | 'run-end'; nodeId?: string; step?: WorkflowRunStep; run?: WorkflowRun };

export interface PipelineView {
  outcome: string;
  error?: string;
  goal?: string;
  gameDir?: string;
  stages: Array<{ id: string; name: string; status: string; entryId?: string | null }>;
  pending: null | {
    kind: 'answer' | 'approval' | 'waiver' | 'gate';
    stageName: string;
    ask: string;
    questions?: Array<{ key: string; question: string; recommended: string }>;
    blocking?: Array<{ name: string; reason: string }>;
  };
  waivers: string[];
  ohmygame: string;
}

// ===== 插件 =====
export interface PluginManifestView {
  id: string;
  name: string;
  description: string;
  version: string;
  color?: string;
  author?: string;
  kind: 'skills' | 'pipeline' | 'workflow' | 'mcp';
  /** 业务分类（game / web / docs / data / media / auto / research / ops），市场按它分组 */
  category?: string;
  skills?: string[];
  pipeline?: { entry: string; title: string };
  /** MCP 插件：加入后给该助手启动这个本地 stdio server，把工具注入给模型 */
  mcp?: { command: string; args?: string[]; env?: Record<string, string> };
  /** 工作流插件提供的图（启用后可在工作流页"从插件新建"） */
  workflows?: WorkflowTemplate[];
  stages?: string[];
  /** 依赖的外部工具（如 Blender 便携版）：插件装好后按清单下载到本机 tools 目录 */
  requires?: ToolRequirement[];
}

/** 插件依赖的工具。两种形态：
 *  1) 自动安装：给了 url + sha256，装插件时下载到本机 tools 目录（Blender 这种开源免费的）
 *  2) 只检测：不给 url（商业软件 / 体积太大 / 需要授权），插件只检测本机有没有，缺了就提示老板自己装 */
export interface ToolRequirement {
  /** blender / ghidra / ida */
  id: string;
  name?: string;
  /** 4.5.17：装到 <tools>/<id>/<version>/ */
  version?: string;
  /** 下载地址；@market/ 开头表示走当前插件市场服务器。留空 = 只检测不下载 */
  url?: string;
  /** 下载文件的 sha256（给 url 时必填，校验不过不装） */
  sha256?: string;
  /** 文件字节数（可选，用来提前校验大小） */
  size?: number;
  /** 解压后要用的可执行文件（相对安装目录），如 blender.exe */
  exe?: string;
  /** 复检：<exe> --version 输出要包含这段文字 */
  expect?: string;
  /** 额外要暴露的命令名 → 同目录可执行文件（如 uv 包里的 uv.exe / uvx.exe）；不写就用 id 对应 exe */
  shims?: Record<string, string>;
  /** 只检测型：在 PATH 里找这些命令（如 adb / java / tshark） */
  commands?: string[];
  /** 只检测型：候选绝对路径（支持 %VAR% 与 ~） */
  paths?: string[];
  /** 只检测型：这些环境变量有值就算装好（如 GHIDRA_INSTALL_DIR） */
  envs?: string[];
  /** 检测到之后，把路径注入 MCP 环境变量用的名字（如 REA_ADB_PATH / GHIDRA_INSTALL_DIR） */
  envName?: string;
  /** 可选依赖：没装上也照样能用插件的其它功能 */
  optional?: boolean;
  /** 给老板看的说明（多大、装到哪、去哪下） */
  note?: string;
}

export type ToolState = 'missing' | 'installing' | 'ready' | 'failed';

export interface ToolStatusView {
  id: string;
  name: string;
  version: string;
  state: ToolState;
  optional?: boolean;
  note?: string;
  /** 安装目录与可执行文件绝对路径（装好后才有） */
  dir?: string;
  exe?: string;
  /** 下载进度（字节） */
  received?: number;
  total?: number;
  error?: string;
  /** true = 只检测不下载（商业软件/超大工具），界面只给安装说明，不出下载按钮 */
  manual?: boolean;
}

export interface WorkflowTemplate {
  title: string;
  description?: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export interface WorkflowTemplateRef {
  pluginId: string;
  pluginName: string;
  index: number;
  title: string;
  description?: string;
  nodeCount: number;
}

export interface PluginView extends PluginManifestView {
  enabled: boolean;
  /** builtin 内置 / user 本地安装 / workspace 已加入某个助手的工作区 */
  source: 'builtin' | 'user' | 'workspace';
  path: string;
  skillSummaries: SkillSummary[];
}

/** 某个助手的插件状态：可加入的全集（joined 标记是否已加入）与已加入的清单 */
export interface AgentPluginsView {
  available: Array<PluginView & { joined: boolean }>;
  joined: PluginView[];
}

// ===== 插件市场（服务器端索引；点安装才下载） =====
export interface MarketPlugin {
  id: string;
  name: string;
  version: string;
  description: string;
  kind: 'skills' | 'pipeline' | 'workflow' | 'mcp';
  /** 业务分类：game / web / docs / data / media / auto / research / ops */
  category?: string;
  color?: string;
  author?: string;
  stages?: string[];
  skills?: string[];
  /** 依赖的外部工具（市场页在装之前就能提示"还要装 Blender"） */
  requires?: ToolRequirement[];
  /** 包大小（字节）与 sha256，下载后必须校验 */
  size: number;
  sha256: string;
  /** 相对索引的下载路径，如 packages/game-studio-0.1.0.bundle.json */
  download: string;
  updatedAt?: string;
}

export interface MarketIndex {
  version: number;
  plugins: MarketPlugin[];
}

export interface MarketEntry extends MarketPlugin {
  installed: boolean;
  installedVersion?: string;
  updateAvailable: boolean;
}

// ===== 任务（频道）：把多个助手放进一个任务里，绑定本地文件夹，指定负责人 =====
export type ChannelBrowser = 'members' | 'none' | { agentId: string };

export interface Channel {
  id: string;
  name: string;
  title: string;
  description: string;
  instructions: string;
  leadAgentId: string | null;
  members: string[];
  folders: string[];
  browser: ChannelBrowser;
  keepMemory: boolean;
  summary?: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelMessage {
  id: string;
  channelId: string;
  seq: number;
  author: { kind: 'owner' | 'agent' | 'system'; id: string; name: string };
  text: string;
  at: string;
}

export interface AgentGroup {
  id: string;
  name: string;
  sortOrder: number;
  createdAt: string;
}

// ===== 资料库：助手工作区里的文件（生成的、上传的） =====
export type LibraryKind = 'image' | 'text' | 'other';

export interface LibraryItem {
  path: string;
  name: string;
  ext: string;
  size: number;
  mtime: string;
  agentId: string;
  agentName: string;
  kind: LibraryKind;
  archived: boolean;
}

export interface LibraryQuery {
  /** 只看某个助手 */
  agentId?: string;
  q?: string;
  /** active=未归档（默认）；archived=已归档；all=全部 */
  scope?: 'active' | 'archived' | 'all';
  sort?: 'recent' | 'name';
  limit?: number;
}

// ===== 工作流（画布）：节点 + 连线，变量池驱动执行 =====
// 模型对齐 Dify：节点带 data（配置）、边带 sourceHandle（分支端口）、
// 变量引用写 {{#节点id.变量#}}，条件节点按分支激活下游，没被激活的节点标 skipped。
export type WorkflowNodeKind =
  | 'start'
  | 'llm'
  | 'code'
  | 'if-else'
  | 'template'
  | 'variable-aggregator'
  | 'human-input'
  | 'knowledge-retrieval'
  | 'end'
  // 画布装饰：不参与执行
  | 'note'
  | 'text'
  | 'shape';

export type WorkflowValueType = 'string' | 'number' | 'boolean' | 'object' | 'array';

/** 起点输入 / 代码节点输入输出的声明 */
export interface WorkflowVariable {
  name: string;
  type?: WorkflowValueType;
  /** 给界面上的人看的名字 */
  label?: string;
  required?: boolean;
  /** 默认值（字符串，运行时按 type 转换） */
  default?: string;
  /** 这个变量从哪个引用取值，如 {{#s1.text#}}（代码节点的输入用） */
  source?: string;
  description?: string;
}

export type WorkflowConditionOp =
  | 'eq'
  | 'neq'
  | 'contains'
  | 'not-contains'
  | 'starts-with'
  | 'ends-with'
  | 'empty'
  | 'not-empty'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'is'
  | 'is-not';

export interface WorkflowCondition {
  left: string;
  op: WorkflowConditionOp;
  right?: string;
}

export interface WorkflowBranch {
  id: string;
  label?: string;
  logic?: 'and' | 'or';
  conditions: WorkflowCondition[];
}

/** 节点配置：按 kind 用其中一部分字段 */
export interface WorkflowNodeData {
  /** start：起点声明的输入变量 */
  inputs?: WorkflowVariable[];
  /** llm */
  prompt?: string;
  system?: string;
  model?: string;
  temperature?: number;
  /** code：在 node:vm 沙箱里跑，必须 return 一个对象 */
  code?: string;
  codeInputs?: WorkflowVariable[];
  codeOutputs?: WorkflowVariable[];
  /** if-else：每个分支一组条件；都不满足走 else 端口 */
  branches?: WorkflowBranch[];
  /** template */
  template?: string;
  /** variable-aggregator：要拼起来的变量引用，如 {{#s1.text#}} */
  aggregate?: string[];
  separator?: string;
  /** human-input */
  ask?: string;
  formType?: 'text' | 'approve';
  /** knowledge-retrieval / human-input 用哪位助手的知识库 / 待办 */
  agentId?: string;
  query?: string;
  topK?: number;
  scoreThreshold?: number;
  /** end：对外输出哪些变量；path 非空时同时写文件 */
  endOutputs?: Array<{ name: string; value: string }>;
  path?: string;
  /** 出错策略：terminate=停下（默认）；continue=记下错误继续跑别的分支 */
  errorStrategy?: 'terminate' | 'continue';
  /** 单节点超时（秒） */
  timeoutSec?: number;
  /** 失败重试次数 */
  retry?: number;
  /** 装饰节点 */
  text?: string;
  color?: string;
  shape?: 'rect' | 'ellipse';
}

/** 画布上的自由绘制笔迹 */
export interface WorkflowStroke {
  color: string;
  width: number;
  /** [[x,y], ...] 画布坐标 */
  points: number[][];
}

export interface WorkflowNode {
  id: string;
  kind: WorkflowNodeKind;
  x: number;
  y: number;
  title?: string;
  desc?: string;
  data: WorkflowNodeData;
}

export interface WorkflowEdge {
  id: string;
  from: string;
  to: string;
  /** 分支端口：if-else 节点用分支 id；其它节点留空 */
  sourceHandle?: string;
}

export interface Workflow {
  id: string;
  title: string;
  description?: string;
  /** 默认用哪位助手的知识库（knowledge-retrieval 节点没单独指定时用它） */
  agentId?: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  strokes: WorkflowStroke[];
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowRunStep {
  nodeId: string;
  kind: string;
  status: 'ok' | 'error' | 'skipped';
  title?: string;
  /** if-else 走了哪个端口 */
  branch?: string;
  /** 节点拿到的输入快照（给调试面板看） */
  input?: string;
  output?: string;
  error?: string;
  ms: number;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  status: 'completed' | 'failed';
  /** 起点输入 */
  inputs?: Record<string, unknown>;
  /** end 节点产出的结构化结果 */
  outputs?: Record<string, unknown>;
  steps: WorkflowRunStep[];
  error?: string;
  startedAt: string;
  finishedAt?: string;
  ms?: number;
}

// ===== 助手模板 =====
export interface AgentTemplate {
  id: string;
  name: string;
  title?: string;
  description: string;
  instructions: string;
  access?: AccessLevel;
  provider?: ProviderId;
  model?: string;
  color?: string;
  builtin: boolean;
}
