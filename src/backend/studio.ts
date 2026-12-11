// Studio 门面：组装所有后端部件，并给主进程一个类型化、带校验的 handle(method, args)。
// 界面只能走这里；每个入参都按"不可信"校验。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentConfig, AgentView, ApiMethod, ChatItem, LearnCandidate, LibraryQuery, PendingResponse, PipelineView, ProviderAdapter, ProviderId, Settings, StudioEvent } from '../shared/types.js';
import { ACCESS_LABELS, asOptionalString, asString, asStringArray, isAccessLevel, isProviderId, newId } from '../shared/utils.js';
import { openDb, type Db } from './db.js';
import { AgentStore, type CreateAgentInput } from './agents.js';
import { MailboxStore } from './mailbox.js';
import { AssignmentStore } from './assignments.js';
import { Attention, type Responder } from './attention.js';
import { Policy } from './policy.js';
import { Bus } from './events.js';
import { SettingsStore } from './settings.js';
import { UsageStore } from './usage.js';
import { DirectProvider } from './providers/direct.js';
import { ClaudeCliProvider } from './providers/claudeCli.js';
import { CodexAppServerProvider } from './providers/codexAppServer.js';
import { OpenCodeProvider } from './providers/openCode.js';
import { WorkBuddyProvider } from './providers/workbuddy.js';
import { QwenWorkProvider } from './providers/qwenwork.js';
import { TraeProvider } from './providers/trae.js';
import { Catalog } from './catalog.js';
import { authHeaders, isLocalEndpoint } from './openaiCompat.js';
import { Runtime } from './runtime.js';
import { Transfers } from './transfers.js';
import { AutomationServer } from './automation.js';
import { Routines } from './routines.js';
import { AGENT_DIR, Knowledge } from './knowledge.js';
import { AgentTemplates } from './templates.js';
import { Channels } from './channels.js';
import { Worktrees } from './worktrees.js';
import { LearnStore } from './learn.js';
import { configureNet, httpFetch, fetchFailureText } from './net.js';
import { Library } from './library.js';
import { Workflows, pipelineGraph, pipelineSpecOf } from './workflows.js';
import { Plugins, type PipelineModule } from './plugins.js';
import { Toolchain } from './toolchain.js';
import { PluginMarket, OFFICIAL_MARKET_URL } from './pluginMarket.js';
import { loadOrchestrator, type OrchestratorLike, type PipelineReport } from './pipelineBridge.js';
import { resolvePaths, type StudioPaths } from './paths.js';
import { McpHost } from './mcpHost.js';
import { PlainCliProvider } from './providers/plainCli.js';
import { setExtraPaths } from './providers/pathEnv.js';
import { findTraeCliExe, findWorkBuddy, findQwenWorkCli } from './providers/detect.js';
import { killAllTrees, track } from './procs.js';
import { QWENWORK_CONFIG_DIR } from './providers/qwenwork.js';
import { detectLocalServers } from './localModels.js';
import { runCustomAssistant } from './customAssistants.js';
import { runAcp } from './providers/acpRunner.js';
import { CORE_DISCIPLINE } from './agentRules.js';
import { listAcpAgents } from './acpRegistry.js';
import { KnowledgeBase } from './knowledgeBase.js';
import { PROVIDERS, providerMeta } from '../shared/providers.js';

export interface StudioOptions {
  dataDir?: string;
  /** 旧 bot（含 src/orchestrator.js）的根目录；默认 studio/ 的上一级 */
  legacyBotRoot?: string;
  log?: (s: string) => void;
  /** 内置浏览器（没接就是 null，助手用浏览器工具时会如实说不可用） */
  browser?: import('./browserHost.js').BrowserExec;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 新建助手时写死的规矩：不猜、要依据、先读再改、交付前自验 */
function buildAgentRules(duty: string): string {
  return [
    `你的岗位：${duty}`,
    '',
    '你必须守的规矩（违反任何一条都算没做好）：',
    '1. 不欺骗、不想当然。不知道就查——看文件、跑命令、查网页；查不到就直说「查不到」，绝不编一个看起来合理的答案。凡是回答「清单 / 数量 / 有哪些 / 状态 / 版本」，必须先查真实来源拿全量，只查到一部分就写清「只覆盖 X，不含 Y」。',
    '2. 回答前自检三问：这句话有证据吗？我查到的是全部还是部分？有没有把「印象」当成「事实」？给结论必须带证据（哪个文件、哪条命令、什么输出），没验证的标「未核实」。',
    '3. 改东西之前先读。没读过就改，等于瞎改。',
    '4. 交付前自己验一遍。没验证过的，不要说「已完成」。',
    '5. 做不了、没把握、范围变大，先问老板（ask_owner），不要自作主张。',
    '6. 不说大话。做不到就明说做不到，不要用漂亮话糊过去。',
    '7. 复杂、跨专业或有风险的事，先找队友讨论（send_message + expects_reply=true），把「问题、你的倾向、要对方判断什么」一次说清；最多两轮，不要客套空转。',
    '8. 讨论必须收敛成三句话：「结论 / 谁来做 / 怎么算做完（验收标准）」，然后各自执行，做完回给发起人。',
    '9. 队友没回时，先推进自己能做的部分，不要空等；同一件事不要重复开话题。',
    '10. 老板说「讨论一下 / 让底下人讨论 / 开个会」时，必须真的给至少两位队友发消息（send_message + expects_reply=true），不许一个人自问自答。',
    '11. 开会必须出纪要：写到工作区 docs/会议纪要-YYYY-MM-DD-<主题>.md，含议题、各人观点、结论、待办（谁做/何时/验收标准），再把结论回给老板。',
    '12. 老板要定期开会/报告时，用 schedule_routine 建 cron 定时任务，prompt 写清议题、要问谁、报告路径。',
    '13. 你是团队的大脑：拆任务、派活、定验收标准、盯进度、验收结果；不要把该派的活自己揽，也不要派出去就不管。',
    '14. 派活写清「交付物 / 何时要 / 怎么算合格」；被派的人只做分内事，做完回给发起人，不擅自扩大范围。',
    '15. 队友交活先验收证据（文件、命令输出、测试结果），不合格打回并说清差在哪。',
    '16. 能本地做的事就用本地工具，不要把大段内容搬进对话；引用文件路径，只贴关键几行。',
  ].join('\n');
}

function appVersion(): string {
  for (const p of [path.join(HERE, '..', '..', 'package.json'), path.join(HERE, '..', '..', '..', 'package.json')]) {
    try {
      return String((JSON.parse(fs.readFileSync(p, 'utf8')) as { version?: string }).version ?? '0.1.0');
    } catch {
      // 继续找下一个位置
    }
  }
  return '0.1.0';
}
/** 旧 bot 的根目录默认是 studio/ 的上一级（E:\AIxiangmu\bot） */
const defaultLegacyBotRoot = (here: string) => path.resolve(here, '..', '..', '..');
/** 内置插件目录：开发时在 studio/plugins；打包后在 app.asar.unpacked（真实文件，才能整份复制进工作区） */
function builtinPluginsRoot(here: string): string {
  // BOT_BUILTIN_PLUGINS 指到源码插件目录：开发时改插件点「刷新」就生效，不用重新打包
  const env = process.env.BOT_BUILTIN_PLUGINS?.trim();
  if (env) return path.resolve(env);
  const p = path.resolve(here, '..', '..', 'plugins');
  const marker = `${path.sep}app.asar${path.sep}`;
  return p.includes(marker) ? p.replace(marker, `${path.sep}app.asar.unpacked${path.sep}`) : p;
}

/** 统一流水线句柄：插件模块与旧桥接编排器都适配成这一种形状 */
interface PipelineHandle {
  stages: Array<{ id: string; name: string }>;
  start(goal: string): Promise<PipelineReport>;
  status(): PipelineReport;
  continue(opts: { answer?: string; decision?: string }): Promise<PipelineReport>;
  drill(id: string): unknown;
  tools(): unknown;
}

export class Studio {
  readonly paths: StudioPaths;
  readonly db: Db;
  readonly bus = new Bus();
  readonly settings: SettingsStore;
  readonly usage: UsageStore;
  readonly agents: AgentStore;
  readonly mailbox: MailboxStore;
  readonly assignments: AssignmentStore;
  readonly attention: Attention;
  readonly runtime: Runtime;
  readonly transfers: Transfers;
  readonly automation: AutomationServer;
  readonly knowledge = new Knowledge();
  readonly kb = new KnowledgeBase((ws) => KnowledgeBase.defaultFile(ws));
  /** 助手加入的 MCP 插件：按 (助手, 插件) 管进程，工具注入给内置模型 */
  readonly mcp = new McpHost((s) => this.log(s));
  readonly claude = new ClaudeCliProvider((agentId) => this.#mcpConfigFor(agentId));
  readonly codex = new CodexAppServerProvider();
  readonly opencode = new OpenCodeProvider();
  readonly workbuddy = new WorkBuddyProvider((agentId) => this.#mcpConfigFor(agentId));
  readonly qwenwork = new QwenWorkProvider((agentId) => this.#mcpConfigFor(agentId));
  readonly trae = new TraeProvider();
  routines!: Routines;
  readonly legacyBotRoot: string;
  readonly browser: import('./browserHost.js').BrowserExec | null;
  /** 浏览器 MCP 配置（给 CLI 助手用）；没生成就是 null */
  private mcpConfigPath: string | null = null;
  /** 按助手生成的 MCP 配置缓存：每个助手一个文件，浏览器才落到它自己那一页 */
  private readonly mcpConfigByAgent = new Map<string, string>();
  /** 会话沙箱建不成的临时备忘（agentId:工作目录 → 重试时间戳），避免每轮都白跑 git */
  #sandboxMissAt = new Map<string, number>();
  readonly plugins: Plugins;
  /** 插件依赖的工具（Blender 便携版等）：下载/校验/解压/复检 */
  readonly toolchain: Toolchain;
  readonly market: PluginMarket;
  readonly templates: AgentTemplates;
  readonly channels: Channels;
  /** 任务隔离副本（git worktree）+ 改动行内批注 */
  readonly worktrees: Worktrees;
  /** 自动学习：老板纠正/打回原因 → 候选规则（确认后才写进长期记忆） */
  readonly learn: LearnStore;
  readonly library: Library;
  readonly workflows: Workflows;
  private pipelineMod: (PipelineModule & { stages?: Array<{ id: string; name: string }>; tools?: () => unknown }) | null = null;
  /** 回退用的旧桥接编排器（没有启用流水线插件时） */
  private orchestrator: OrchestratorLike | null = null;
  /** 旧 bot 流水线加载失败的原因（给界面/日志看） */
  orchestratorError: string | null = null;
  private readonly log: (s: string) => void;

  constructor(opts: StudioOptions = {}) {
    this.log = opts.log ?? (() => {});
    this.legacyBotRoot = opts.legacyBotRoot ?? defaultLegacyBotRoot(HERE);
    this.browser = opts.browser ?? null;
    this.paths = resolvePaths(opts.dataDir);
    this.db = openDb(this.paths.dataDir);
    this.settings = new SettingsStore(this.db);
    this.usage = new UsageStore(this.db, () => this.settings.get(), (patch) => this.settings.set(patch));
    this.toolchain = new Toolchain({
      root: path.join(this.paths.dataDir, 'tools'),
      log: (s) => this.log(s),
      // 清单里写 @market/ 就跟着当前市场地址走，老板换服务器不用改插件
      resolveUrl: (u) => (u.startsWith('@market/') ? `${this.settings.get().pluginMarketUrl || OFFICIAL_MARKET_URL}/${u.slice('@market/'.length)}` : u),
      onChange: () => this.#emitTools(),
    });
    this.plugins = new Plugins(
      builtinPluginsRoot(HERE),
      path.join(this.paths.dataDir, 'plugins'),
      () => this.settings.get().enabledPlugins,
      (ids) => this.settings.set({ enabledPlugins: ids }),
      (p) => this.toolchain.envFor(p.requires ?? []),
    );
    this.market = new PluginMarket({
      // 没填地址就走官方市场：客户开箱就能装插件，不用先配服务器
      baseUrl: () => this.settings.get().pluginMarketUrl || OFFICIAL_MARKET_URL,
      plugins: this.plugins,
      userRoot: path.join(this.paths.dataDir, 'plugins'),
      trashRoot: path.join(this.paths.dataDir, 'plugins', '.trash'),
      log: (s) => this.log(s),
    });
    this.templates = new AgentTemplates(
      path.join(this.paths.dataDir, 'templates'),
      path.join(this.paths.dataDir, 'templates', '.trash'),
    );
    // 插件技能按助手给：工作区里加入的副本优先，其次全局启用且这个助手允许的插件
    this.knowledge.pluginSkills = (agent) => {
      const joined = this.plugins.agentSkills(agent.workspacePath);
      const joinedIds = new Set(joined.map((s) => s.plugin));
      const allowed = agent.plugins;
      const global = this.plugins
        .skills()
        .filter((s) => !joinedIds.has(s.plugin) && (allowed === undefined || allowed.includes(s.plugin)));
      return [...joined, ...global];
    };

    this.attention = new Attention(
      (agentId, pending) => this.bus.emit({ type: 'pending-changed', agentId, pending }),
      (t) => this.log(t),
    );
    this.mailbox = new MailboxStore(this.db, (agentId) => this.#onMailboxChanged(agentId));
    this.assignments = new AssignmentStore(this.db);
    this.agents = new AgentStore(this.db, this.paths, { provider: 'direct', model: '' });

    // 只登记、暂不驱动的服务商：用通用 CLI 适配器（能查版本、能起非交互对话；noRun 的会明确报错）
    const plainProviders = Object.fromEntries(
      PROVIDERS.filter((p) => p.plain).map((p) => [p.id, new PlainCliProvider({ id: p.id, displayName: p.name, ...p.plain! })]),
    ) as Partial<Record<ProviderId, ProviderAdapter>>;

    const directProvider = new DirectProvider({
        settings: () => this.settings.get(),
        sharedRoot: this.paths.sharedRoot,
        resolveAgent: (id) => this.#resolveAgent(id),
        getAgent: (id) => this.agents.get(id),
        // 队友交接单被截断时，让对方能查原话
        readMateMessages: (ref, keyword, limit) => {
          const target = this.agents.get(ref) ?? this.agents.list().find((a) => a.name === ref);
          if (!target) throw new Error(`没有叫「${ref}」的队友`);
          return this.mailbox.searchAgentMessages(target.id, keyword, limit).map((m) => ({ at: m.at, text: m.text }));
        },
        // 团队名单 + 实时状态：主助手靠它判断该派活、该排队还是该打断（team_status 工具同源）
        teammates: () => this.views().map((a) => {
          const active = this.mailbox.activeDelivery(a.id);
          const cur = active ? (this.mailbox.getMessage(active.messageId)?.text ?? '') : '';
          return {
            name: a.name,
            description: a.description,
            status: a.status,
            queueLength: a.queueLength,
            paused: a.paused,
            current: cur.replace(/\s+/g, ' ').slice(0, 60),
            last: (a.lastPreview ?? '').replace(/\s+/g, ' ').slice(0, 60),
            // 手上还欠着什么：系统记的派活状态，主助手派活前看这个
            open: this.assignments.counts(a.id),
            openList: this.assignments
              .listByAssignee(a.id, true)
              .map((x) => ({ title: x.title, status: x.status })),
          };
        }),
        assignTask: (input) => this.assignTaskForAgent(input),
        reviewTask: (input) => this.reviewAssignment(input),
        submitSelfCheck: (input) => this.submitSelfCheckForAgent(input),
        holdTeam: (input) => this.holdTeam(input),
        resumeTeam: (input) => this.resumeTeam(input),
        workspacePeers: (id) => this.workspacePeers(id),
        createRoutine: (r) => this.routines.save({ ...r, enabled: true }),
        knowledge: this.knowledge,
        knowledgeBase: { write: (ws, input) => this.kb.write(ws, input), search: (ws, q, n) => this.kb.search(ws, q, n), list: (ws) => this.kb.list(ws), remove: (ws, id) => this.kb.remove(ws, id) },
        browser: () => this.browser,
        createAgent: (input) => this.createAgentForParent(input),
        profiles: () => {
          const cur = this.settings.get();
          return {
            list: cur.directProfiles.map((p) => ({ id: p.id, name: p.name, model: p.model })),
            active: cur.activeDirectProfile || cur.directProfiles[0]?.id || '',
          };
        },
        createTask: (input) => this.createTaskForAgent(input),
        addToTask: (input) => this.addAgentToTask(input),
        listTasks: () => this.listTasksForAgents(),
        // MCP：只启动老板亲手「加入插件」后落到这个助手工作区的 server
        mcp: {
          tools: (agentId) => {
            const a = this.agents.get(agentId);
            if (!a) return Promise.resolve([]);
            const servers = this.plugins.mcpServers(a.workspacePath).map((s) => ({ ...s, cwd: a.workspacePath }));
            return this.mcp.toolsFor(agentId, servers);
          },
          call: (agentId, server, tool, args) => this.mcp.call(agentId, server, tool, args),
        },
        // 工作流：助手把「固定步骤、要反复做」的活做成能跑的画布
        workflows: {
          list: () => this.workflows.list().map((w) => ({ id: w.id, title: w.title, steps: w.nodes.length, editable: pipelineSpecOf(w) !== null })),
          get: (id) => {
            const w = this.workflows.get(id);
            return { id: w.id, title: w.title, spec: pipelineSpecOf(w) };
          },
          create: (input) => {
            const { nodes, edges } = pipelineGraph(input);
            const w = this.workflows.create({ title: input.name, nodes, edges });
            return { id: w.id, title: w.title };
          },
          update: (id, patch) => {
            const cur = pipelineSpecOf(this.workflows.get(id));
            if (!cur) throw new Error('这个工作流不是按「目标→步骤→输出」建的（画布里有别的节点），请在界面上手工改');
            const spec = {
              name: patch.name ?? cur.name,
              goal: patch.goal !== undefined ? patch.goal : cur.goal,
              steps: patch.steps ?? cur.steps,
              output: patch.output !== undefined ? patch.output : cur.output,
            };
            const { nodes, edges } = pipelineGraph(spec);
            const saved = this.workflows.save(id, { title: spec.name, nodes, edges });
            return { id: saved.id, title: saved.title };
          },
          run: async (id) => {
            const r = await this.workflows.run(id);
            return {
              status: r.status,
              error: r.error,
              steps: r.steps.map((s) => ({ title: s.title, status: s.status, output: s.output, error: s.error })),
            };
          },
        },
      });

    const providers = {
      direct: directProvider,
      // 本机 Ollama / LM Studio 跟内置接口是同一套逻辑：地址与模型来自助手绑定的接口
      local: directProvider,
      'claude-cli': this.claude,
      'codex-app-server': this.codex,
      opencode: this.opencode,
      workbuddy: this.workbuddy,
      qwenwork: this.qwenwork,
      trae: this.trae,
      ...plainProviders,
    } as Record<ProviderId, ProviderAdapter>;

    this.runtime = new Runtime({
      db: this.db,
      agents: this.agents,
      mailbox: this.mailbox,
      attention: this.attention,
      bus: this.bus,
      providers,
      settings: () => this.settings.get(),
      resolveAgent: (id) => this.#resolveAgent(id),
      // 派活状态跟着投递自动走（todo → doing → review），模型改不了
      assignmentHook: {
        markDeliveryRunning: (deliveryId) => this.assignments.markDeliveryRunning(deliveryId),
        markDeliveryEnded: (deliveryId, status, note) => this.assignments.markDeliveryEnded(deliveryId, status, note),
      },
      onAgentsChanged: () => this.#emitAgents(),
      onThreadsChanged: (agentId) => this.#emitThreads(agentId),
      // 任务隔离副本：派活时把这一轮的工作目录指到副本（任务内派生的投递沿用同一个副本）
      cwdForDelivery: (deliveryId, agentId) => this.#cwdForTurn(deliveryId, agentId),
      inheritCwd: (deliveryId, cwd) => this.channels.inheritCwd(deliveryId, cwd),
    });
    this.routines = new Routines(this.db, (agentId, routines) => this.bus.emit({ type: 'routines-changed', agentId, routines }), async (r) => {
      const agent = this.agents.get(r.agentId);
      if (!agent) throw new Error('这个队友已被删除');
      const receipt = this.mailbox.enqueue({
        sender: { kind: 'automation' },
        recipientAgentIds: [r.agentId],
        threadId: r.isolated ? this.agents.createThread(r.agentId, `自动化：${r.name}`).id : undefined,
        text: `【自动化任务：${r.name}】\n${r.prompt}`,
        clientMessageId: `routine:${r.id}:${Date.now()}`,
      });
      this.runtime.kick(r.agentId);
      return receipt.deliveries.map((d) => d.id);
    }, (agentId) => this.mailbox.listDeliveries(agentId));
    this.worktrees = new Worktrees({ db: this.db, root: path.join(this.paths.dataDir, 'worktrees'), log: (s) => this.log(s) });
    this.learn = new LearnStore({ db: this.db, log: (s) => this.log(s) });
    this.channels = new Channels({
      db: this.db,
      agents: this.agents,
      mailbox: this.mailbox,
      bus: this.bus,
      kick: (id) => this.runtime.kick(id),
      log: (s) => this.log(s),
      worktrees: this.worktrees,
    });
    this.library = new Library(this.db, this.agents);
    this.workflows = new Workflows({
      db: this.db,
      complete: async ({ prompt, system, model, temperature, signal }) => {
        const s = this.settings.get();
        if (!s.directBaseUrl) throw new Error('内置模型未配置：请在设置里填接口地址（本机 Ollama 这类服务不用密钥）');
        const useModel = model || s.directModel;
        if (!useModel) throw new Error('内置模型未配置：请在设置里选一个模型');
        const ac = new AbortController();
        const onAbort = () => ac.abort();
        signal?.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(() => ac.abort(), s.commandTimeoutMs || 120_000);
        try {
          const messages: Array<{ role: string; content: string }> = [];
          if (system?.trim()) messages.push({ role: 'system', content: system });
          messages.push({ role: 'user', content: prompt });
          const res = await httpFetch(`${s.directBaseUrl.replace(/\/+$/, '')}/chat/completions`, {
            method: 'POST',
            signal: ac.signal,
            headers: { 'Content-Type': 'application/json', ...authHeaders(s.directApiKey) },
            body: JSON.stringify({
              model: useModel,
              messages,
              ...(temperature !== undefined ? { temperature } : {}),
            }),
          });
          if (!res.ok) throw new Error(`模型接口失败 HTTP ${res.status}：${(await res.text()).slice(0, 200)}`);
          const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
          const text = j.choices?.[0]?.message?.content;
          if (!text) throw new Error('模型没有返回内容');
          return String(text);
        } catch (e) {
          if ((e as Error).name === 'AbortError') throw new Error(`模型调用超时（${Math.round((s.commandTimeoutMs || 120_000) / 1000)}s）`);
          throw e instanceof Error ? e : new Error(String(e));
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
        }
      },
      writeOutput: (target, text) => {
        const abs = path.isAbsolute(target) ? target : path.join(this.paths.sharedRoot, 'workflows', target);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, text, 'utf8');
        return abs;
      },
      // 人工确认节点：挂到现有审批/提问上，老板在界面上答完才继续
      askHuman: async (req) => {
        const agentId = req.agentId || this.agents.list()[0]?.id;
        if (!agentId) throw new Error('没有可用的助手来处理人工确认');
        const answers = await this.attention.requestInput(
          agentId,
          'workflow',
          [
            {
              id: `wf-${Date.now().toString(36)}`,
              header: req.title.slice(0, 40),
              question: req.question.slice(0, 4000),
              options: req.options?.length ? req.options.map((label) => ({ label })) : null,
            },
          ],
          false,
        );
        if (!answers) return null;
        const first = Object.values(answers)[0];
        return first?.join('、') ?? null;
      },
      // 知识库检索节点：用助手自己工作区的知识库（不接外部向量库）
      searchKnowledge: (agentId, query, topK) => {
        const a = this.agents.get(agentId);
        if (!a) return [];
        return this.kb.search(a.workspacePath, query, topK).map((h) => ({ title: h.title, body: h.body, score: h.score }));
      },
      defaultAgentId: () => this.agents.list()[0]?.id,
    });
    this.transfers = new Transfers(this.paths.transfersRoot, this.db);
    this.automation = new AutomationServer({
      dataDir: this.paths.dataDir,
      enabled: () => this.settings.get().automationEnabled,
      port: () => this.settings.get().automationPort,
      listAgents: () => this.views().map((v) => ({ id: v.id, name: v.name, status: v.status, queueLength: v.queueLength, pendingCount: v.pendingCount, allowAutomation: v.allowAutomation })),
      send: (agentId, text, expectsReply, clientMessageId) => {
        const r = this.mailbox.enqueue({ sender: { kind: 'automation' }, recipientAgentIds: [agentId], text, expectsReply, clientMessageId });
        this.runtime.kick(agentId);
        return { messageId: r.messageId, deliveries: r.deliveries.map((d) => ({ id: d.id, status: d.status, position: d.position })) };
      },
      getDelivery: (agentId, deliveryId) => this.mailbox.getDelivery(agentId, deliveryId),
      listPending: (agentId) => this.attention.list(agentId),
      respond: (requestId, body) => this.attention.respond(requestId, this.#parseResponse(body), { owner: false, automation: true }),
      browser: () => this.browser,
      log: this.log,
    });
  }

  async start(): Promise<void> {
    // 老板在设置里加的"助手文件夹"要先进 PATH，探测和启动才找得到；
    // 插件装好的工具（blender 等）也放进 PATH，助手直接敲名字就能用
    setExtraPaths([...this.settings.get().agentFolders, this.toolchain.binDir]);
    // 出网代理按老板设置来（默认跟随系统代理，Clash/v2rayN 的系统代理模式靠它才能通）
    configureNet({ mode: this.settings.get().proxyMode, url: this.settings.get().proxyUrl });
    // 不再自动创建"AI 头头"：老板进来自己创建助手、自己命名（模板只作起点）。
    this.#retireLegacyDefaultAgent();
    if (this.agents.list().length === 0) this.log('[启动] 还没有助手，等老板创建');
    const prunedTasks = this.channels.prune();
    if (prunedTasks) this.log(`[清理] 有 ${prunedTasks} 个任务组的成员已被删除，已剔除幽灵成员/空任务`);
    const recovered = this.runtime.start();
    if (recovered.deliveries) this.log(`[恢复] 上次有 ${recovered.deliveries} 条未完成投递，已标为 interrupted`);
    if (recovered.turns) this.log(`[恢复] 上次遗留 ${recovered.turns} 个 running 回合，已标为「已中断」`);
    const scheduled = this.routines.start();
    if (scheduled) this.log(`[定时] 已挂上 ${scheduled} 个定时任务`);
    await this.automation.sync();
    this.#writeBrowserMcpConfig();
    await this.#loadPipeline();
    this.#emitAgents();
  }

  /** 个人中心：本机的用户、数据目录、用量统计（没有云账号，就不假装有） */
  #profile() {
    const count = (sql: string): number => {
      try {
        const row = this.db.prepare(sql).get() as { n?: number } | undefined;
        return Number(row?.n ?? 0);
      } catch {
        return 0;
      }
    };
    let storageBytes = 0;
    try {
      for (const f of fs.readdirSync(this.paths.dataDir)) {
        const st = fs.statSync(path.join(this.paths.dataDir, f));
        if (st.isFile()) storageBytes += st.size;
      }
    } catch {
      // 读不到就算 0，不影响其他信息
    }
    const s2 = this.settings.get();
    return {
      user: os.userInfo().username,
      host: os.hostname(),
      platform: `${os.type()} ${os.release()} (${process.arch})`,
      version: appVersion(),
      dataDir: this.paths.dataDir,
      counts: {
        agents: this.agents.list().length,
        threads: count('SELECT COUNT(*) AS n FROM threads'),
        messages: count('SELECT COUNT(*) AS n FROM messages'),
        channels: count('SELECT COUNT(*) AS n FROM channels'),
        routines: count('SELECT COUNT(*) AS n FROM routines'),
        plugins: this.plugins.list().length,
      },
      automation: { enabled: s2.automationEnabled, port: s2.automationPort },
      storageBytes,
    };
  }

  /** 给 CLI 助手写一份 MCP 配置：指向本机自动化 API 的 /v1/browser 通道 */
  #writeBrowserMcpConfig(): void {
    // 端口或令牌变了，按助手生成的那批旧文件全部作废
    this.mcpConfigByAgent.clear();
    try {
      const s = this.settings.get();
      const file = path.join(this.paths.dataDir, 'browser-mcp.json');
      const script = path.resolve(HERE, '..', '..', 'scripts', 'mcp-browser.mjs');
      fs.writeFileSync(
        file,
        JSON.stringify(
          {
            mcpServers: {
              studio_browser: {
                command: process.execPath,
                args: [script],
                env: {
                  ELECTRON_RUN_AS_NODE: '1',
                  STUDIO_BASE_URL: `http://127.0.0.1:${s.automationPort}`,
                  STUDIO_TOKEN: this.automation.token,
                },
              },
            },
          },
          null,
          2,
        ),
        { mode: 0o600 },
      );
      this.mcpConfigPath = file;
    } catch (e) {
      this.log(`[浏览器] MCP 配置写不出来：${(e as Error).message}`);
      this.mcpConfigPath = null;
    }
  }

  /**
   * 某个 CLI 助手该用的 MCP 配置：每个助手一份。
   * env 里带 STUDIO_AGENT_ID，这样它点开的网页落在它自己那一页；
   * 同时把该助手「加入插件」里的 MCP server 一起并进去，CLI 助手也能用。
   */
  #mcpConfigFor(agentId?: string): string | null {
    if (!agentId) return this.mcpConfigPath;
    const agent = this.agents.get(agentId);
    const extra = agent ? this.plugins.mcpServers(agent.workspacePath) : [];
    let raw: { mcpServers?: Record<string, Record<string, unknown>> } = {};
    if (this.mcpConfigPath) {
      try {
        raw = JSON.parse(fs.readFileSync(this.mcpConfigPath, 'utf8')) as typeof raw;
      } catch {
        raw = {};
      }
    }
    const servers: Record<string, Record<string, unknown>> = { ...(raw.mcpServers ?? {}) };
    const srv = servers.studio_browser;
    if (srv) servers.studio_browser = { ...srv, env: { ...((srv.env as Record<string, string> | undefined) ?? {}), STUDIO_AGENT_ID: agentId } };
    for (const m of extra) {
      servers[`plugin_${m.id}`] = { command: m.command, args: m.args, env: m.env, cwd: agent!.workspacePath };
    }
    if (!Object.keys(servers).length) return null;
    const body = JSON.stringify({ ...raw, mcpServers: servers }, null, 2);
    const file = path.join(this.paths.dataDir, `browser-mcp-${agentId.replace(/[^\w-]/g, '_')}.json`);
    try {
      if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== body) fs.writeFileSync(file, body, { mode: 0o600 });
      this.mcpConfigByAgent.set(agentId, file);
      return file;
    } catch (e) {
      this.log(`[MCP] 按助手写 MCP 配置失败，退回公共配置：${(e as Error).message}`);
      return this.mcpConfigPath;
    }
  }

  /** 服务商动作：只返回固定命令（不拼接任何用户输入），由主进程开终端执行 */
  #providerAction(id: string, action: string): { command: string; note?: string } {
    const scripts = path.resolve(HERE, '..', '..', 'scripts');
    if (action === 'login') {
      // 有专门登录脚本的走脚本（会帮用户把 CLI 起来）
      if (id === 'workbuddy') {
        const w = findWorkBuddy();
        if (!w) throw new Error('没找到 CodeBuddy CLI（可设置 BOT_WORKBUDDY_EXE 指向 codebuddy.exe）');
        // CLI 没有 login 子命令，桌面版登录也不共享：只能在交互模式里输入 /login。
        // 所以打开一个跑着 CLI 的终端，并在窗口里写清楚该输什么。
        const launch = w.standalone ? `"${w.cli}"` : `"${w.node}" "${w.cli}"`;
        return {
          command: `echo Type  /login  then press Enter. Finish sign-in in the browser, then type  /exit  to quit.\r\necho.\r\n${launch}`,
          note: '窗口里输入 /login 完成登录，然后 /exit 退出，回来点「探测」',
        };
      }
      if (id === 'qwenwork') {
        const exe = findQwenWorkCli();
        if (exe) {
          // 登录完顺手自检：直接把 CLI 的真实结果打在同一个窗口里，省得回界面猜
          return {
            command: `"${exe}" --config-dir "${QWENWORK_CONFIG_DIR}" login\r\necho.\r\necho === after-login check ===\r\n"${exe}" --config-dir "${QWENWORK_CONFIG_DIR}" --list-models`,
            note: '登录完成后窗口会自动跑一次自检，把结果发我或直接看',
          };
        }
        return { command: `"${path.join(scripts, 'login-qwenwork.cmd')}"`, note: '在弹出的窗口里按提示登录' };
      }
      if (id === 'trae') {
        // traecli 可能装在非默认盘（官方脚本认 TRAECLI_INSTALL_DIR），这里按实测到的绝对路径开终端，
        // 免得新终端 PATH 没刷新导致「点了登录却没反应」
        const exe = findTraeCliExe();
        if (exe) return { command: `"${exe}" login`, note: '在弹出的窗口里用浏览器完成登录，完事回来点「探测」' };
      }
      const meta = providerMeta(id as Parameters<typeof providerMeta>[0]);
      if (!meta) throw new Error(`未知服务商：${id}`);
      if (!meta.login) throw new Error(`${meta.name} 没有统一的登录命令，请直接运行 ${meta.cliName ?? meta.name}`);
      return { command: meta.login, note: '在弹出的窗口里按提示登录，完成后回来点「探测」' };
    }
    if (action === 'install') {
      const meta = providerMeta(id as Parameters<typeof providerMeta>[0]);
      if (!meta) throw new Error(`未知服务商：${id}`);
      if (!meta.install) {
        throw new Error(meta.group === 'cn'
          ? `${meta.name} 随桌面版安装，不用单独装`
          : `${meta.name} 的安装方式以官网为准，这里不给可能跑错的命令`);
      }
      return { command: meta.install, note: '安装完成后回到这里点「探测」' };
    }
    throw new Error(`未知操作：${action}`);
  }

  /**
   * 旧版本会自动建一个「AI 头头」。现在不建了，但老数据里可能还留着这一条。   * 只处理"确实是旧默认助手"且"一句话都没说过"的那一个：隐藏它（不删，能在"已隐藏"里恢复）。
   */
  #retireLegacyDefaultAgent(): void {
    const legacy = this.agents
      .list()
      .find(
        (a) =>
          a.name === 'AI 头头' &&
          a.title === '项目经理 · 唯一对接口' &&
          (a.instructions ?? '').startsWith('你是「AI 头头」，老板唯一的对接人') &&
          !a.hidden &&
          this.mailbox.listMessages(a.id, 1).length === 0,
      );
    if (!legacy) return;
    this.agents.update(legacy.id, { hidden: true });
    this.log('[迁移] 旧版本自动创建的「AI 头头」已隐藏（没删，可在"已隐藏"里恢复）');
  }

  private closed = false;

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    // 1) 先停定时器，不再产生新任务
    this.routines.stop();
    // 2) 把在跑的这一轮标成中断（先落库，再杀进程）
    try {
      await this.runtime.shutdown();
    } catch (e) {
      this.log(`[退出] 停助手时出错：${(e as Error).message}`);
    }
    // 3) 先关 MCP server（是我们自己起的子进程），再按进程树杀干净：CLI 助手、终端命令、脚本通道都可能留下孙进程
    this.mcp.closeAll();
    const killed = killAllTrees();
    if (killed) this.log(`[退出] 已清理 ${killed} 个子进程树`);
    // 4) 关自动化接口与数据库
    try {
      await this.automation.close();
    } catch {
      // 端口已经关了也算正常
    }
    try {
      this.db.close();
    } catch {
      // 数据库已关
    }
  }

  // ===== 视图 =====
  views(): AgentView[] {
    return this.agents.list().map((a) => {
      // 老助手的工作区也补齐 MEMORY.md/skills/plugins，老板打开目录就能看到自己的文件
      this.agents.ensureWorkspace(a);
      const q = this.mailbox.listDeliveries(a.id, ['queued']).length;
      const pending = this.attention.count(a.id);
      const msgs = this.mailbox.listMessages(a.id, 1);
      const last = msgs.find((m) => m.author === 'agent');
      return { ...a, status: this.runtime.isRunning(a.id) ? 'working' : pending ? 'waiting' : 'idle', queueLength: q, pendingCount: pending, paused: this.mailbox.isPaused(a.id), lastPreview: last?.text.slice(0, 80) };
    });
  }

  #resolveAgent(idOrName: string): AgentConfig | undefined {
    const list = this.agents.list();
    return list.find((a) => a.id === idOrName) ?? list.find((a) => a.name === idOrName);
  }

  /** 采纳一条候选规则：原样追加到该助手的 MEMORY.md，再标记已采纳（写失败就不标记） */
  #acceptLearnCandidate(id: string): LearnCandidate {
    const c = this.learn.get(id);
    if (!c) throw new Error('这条候选规则不存在（可能已被处理）');
    const agent = this.agents.require(c.agentId);
    const cur = this.knowledge.getMemory(agent).trimEnd();
    const head = '## 学到的规矩（老板确认过）';
    const quote = c.quote.replace(/\s+/g, ' ').trim().slice(0, 300);
    const entry = [
      `- ${c.text}`,
      quote ? `  > 原文：「${quote}」 · 来源：${c.source}` : `  > 来源：${c.source}`,
    ].join('\n');
    const next = cur.includes(head) ? `${cur}\n${entry}` : `${cur ? `${cur}\n\n` : ''}${head}\n${entry}`;
    this.knowledge.setMemory(agent, `${next}\n`);
    this.db.dispatch('agent', agent.id, 'memory-updated', { bytes: next.length });
    return this.learn.decide(id, 'accepted');
  }

  /**
   * 老板直接跟助手说话时，如果是在纠偏（不对 / 改成 / 以后别…），把这句话提成候选规则。
   * 只提候选，不动记忆、不动技能——确认是老板的事。
   */
  #learnFromUserMessage(agentId: string, text: string, threadId?: string) {
    const rule = LearnStore.fromCorrection(text);
    if (!rule) return;
    if (!this.agents.get(agentId)) return;
    this.learn.add({ agentId, text: rule, quote: text, source: '老板纠偏', sourceRef: threadId ?? '' });
  }

  /**
   * 这一轮该在哪个目录跑：任务副本优先；没进任务的助手/Bot 用它自己的会话沙箱。
   * 会话沙箱每人一个、跨轮复用（每轮新建会让下一轮看不到上一轮的改动）。
   * 不是 git 仓库 / 仓库没提交 / 老板关掉了开关，都如实降级成助手自己的工作目录。
   */
  async #cwdForTurn(deliveryId: string, agentId: string): Promise<string | undefined> {
    const task = this.channels.cwdForDelivery(deliveryId);
    if (task) return task;
    if (this.settings.get().sessionSandbox === false) return undefined;
    const agent = this.agents.get(agentId);
    if (!agent || !agent.workspacePath) return undefined;
    // CLI 类助手/Bot 换工作目录会切断 --resume 的会话归属（历史直接找不到），
    // 而且它们本来就在各自独立的 workspacePath 里干活，所以只给内置模型建沙箱。
    if (agent.provider !== 'direct') return undefined;
    // 不是 git 仓库时建不成，而且每次都要起几个 git 子进程（Windows 上要一秒多）：
    // 失败后 5 分钟内不再重试，避免每一轮都被拖慢
    const missKey = agentId + ':' + agent.workspacePath;
    if ((this.#sandboxMissAt.get(missKey) ?? 0) > Date.now()) return undefined;
    const made = await this.worktrees.ensureForAgent(agentId, agent.workspacePath);
    // 建成后清掉失败缓存；没建成会在下面重新记上
    if (made.error) {
      // 降级不静默：日志里写清是谁、为什么没建成
      this.#sandboxMissAt.set(missKey, Date.now() + 300000);
      this.log(`会话沙箱没建成（${agent.name}）：${made.error}`);
      return undefined;
    }
    this.#sandboxMissAt.delete(missKey);
    return made.path;
  }

  /**
   * 老板改了权限档位后，把"按新档位本来就不该问"的挂起审批直接放行。
   * 不这么做的话会僵住：老板已经点了「全权」，但那条命令还在等他点第二下。
   * 只结算普通审批：发布/付费（ownerOnly）和建助手（要在弹窗里选接口/模型）不代劳。
   */
  #settleApprovalsByAccess(agent: AgentConfig) {
    const policy = new Policy(agent, this.paths.sharedRoot);
    for (const item of this.attention.list(agent.id)) {
      if (item.type !== 'approval' || item.ownerOnly || item.setup) continue;
      const decision = item.command ? policy.checkCommand(item.command) : item.path ? policy.checkWrite(item.path) : null;
      if (!decision || decision.approval === 'ask') continue;
      try {
        this.attention.respond(item.requestId, { decision: 'accept' }, { owner: true });
      } catch {
        // 已经结束/被拒了，忽略
      }
    }
  }

  /** 和这个助手共用同一个工作区的其他助手（实时算，符号链接/大小写都归一） */
  workspacePeers(agentId: string): string[] {
    const me = this.agents.get(agentId);
    if (!me) return [];
    const norm = (p: string) => {
      try {
        return fs.realpathSync.native(p).replace(/\\+$/, '').toLowerCase();
      } catch {
        return path.resolve(p).replace(/\\+$/, '').toLowerCase();
      }
    };
    const mine = norm(me.workspacePath);
    return this.agents
      .list()
      .filter((x) => x.id !== agentId && norm(x.workspacePath) === mine)
      .map((x) => x.name);
  }

  /** 主 agent 建助手：写规则 + 把专属技能落到它自己的工作区 */
  createAgentForParent(input: {
    name: string;
    duty: string;
    access?: 'workspace' | 'ask' | 'full';
    model?: string;
    /** 建人的父助手：子助手落在父助手工作区下的 team/<名字>，不跑回数据目录 */
    parentId?: string;
    skills?: Array<{ name: string; content: string }>;
    setup?: { profile: string; model: string; newBaseUrl?: string; newApiKey?: string };
  }) {
    // 老板在弹窗里选了「新建接口」：存成一条新接口，并**只给这个助手绑定**，不切换全局启用项
    let profileId = this.settings.get().activeDirectProfile || undefined;
    let model = input.model;
    if (input.setup?.newBaseUrl) {
      const cur = this.settings.get();
      const list = [...cur.directProfiles];
      const id = newId('prof');
      list.push({ id, name: `新接口 ${list.length + 1}`, baseUrl: input.setup.newBaseUrl, apiKey: input.setup.newApiKey ?? '', model: input.setup.model });
      this.settings.set({ directProfiles: list });
      profileId = id;
      model = model ?? input.setup.model;
    } else if (input.setup?.profile) {
      profileId = input.setup.profile;
      const p = this.settings.get().directProfiles.find((x) => x.id === profileId);
      model = model ?? p?.model;
    }
    const s = this.settings.get();
    // 子助手要跟父助手在同一个工作空间里干活：默认落到 <父工作区>/team/<名字>
    let workspacePath: string | undefined;
    const parent = input.parentId ? this.agents.get(input.parentId) : undefined;
    if (parent) {
      const safe = input.name.replace(/[^\w\u4e00-\u9fa5-]/g, '_').slice(0, 40) || 'agent';
      workspacePath = path.join(parent.workspacePath, 'team', safe);
      // 同名助手不共用一个目录，避免互相覆盖
      if (fs.existsSync(workspacePath)) workspacePath = `${workspacePath}-${newId('a').slice(-5)}`;
    }
    const a = this.agents.create({
      name: input.name,
      description: input.duty,
      instructions: buildAgentRules(input.duty),
      provider: s.defaultProvider,
      model: model ?? (s.defaultModel || undefined),
      profileId,
      access: input.access ?? 'ask',
      workspacePath,
    });
    for (const sk of input.skills ?? []) {
      const safe = sk.name.replace(/[^\w\u4e00-\u9fa5-]/g, '_').slice(0, 40) || 'skill';
      const dir = path.join(a.workspacePath, AGENT_DIR, 'skills', safe);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'SKILL.md'), sk.content, 'utf8');
    }
    this.#emitAgents();
    return { id: a.id, name: a.name };
  }

  /** 建任务：主 agent 用它把团队拉起来（自己默认是负责人） */
  createTaskForAgent(input: { name: string; purpose?: string; members?: string[]; lead?: string; creatorId: string }) {
    const all = this.agents.list();
    const resolve = (x: string) => all.find((a) => a.id === x || a.name === x)?.id;
    const ids = [...new Set((input.members ?? []).map(resolve).filter((x): x is string => Boolean(x)))];
    if (!ids.includes(input.creatorId)) ids.unshift(input.creatorId);
    const leadId = input.lead ? resolve(input.lead) : input.creatorId;
    const c = this.channels.create({
      name: input.name,
      description: input.purpose,
      members: ids,
      leadAgentId: leadId && ids.includes(leadId) ? leadId : ids[0],
    });
    return { id: c.id, name: c.name, members: c.members };
  }

  /** 把人加进任务（已在里面就原样返回） */
  addAgentToTask(input: { task: string; agent: string }) {
    const c = this.channels.list().find((x) => x.id === input.task || x.name === input.task);
    if (!c) throw new Error(`没有这个任务：${input.task}`);
    const a = this.agents.list().find((x) => x.id === input.agent || x.name === input.agent);
    if (!a) throw new Error(`没有这个助手：${input.agent}`);
    const members = c.members.includes(a.id) ? c.members : [...c.members, a.id];
    const next = members === c.members ? c : this.channels.update(c.id, { members });
    return { name: next.name, members: next.members.map((id) => this.agents.get(id)?.name ?? id) };
  }

  /** 列任务（给主 agent 看有没有现成的） */
  listTasksForAgents() {
    return this.channels.list().map((c) => ({
      name: c.name,
      lead: this.agents.get(c.leadAgentId ?? '')?.name ?? '（未设）',
      members: c.members.map((id) => this.agents.get(id)?.name ?? id),
    }));
  }

  /** 派活：记一条 assignment，并把指令送进对方队列。状态之后由 runtime 自动推进（模型改不了）。 */
  assignTaskForAgent(input: { from: string; to: string; title: string; spec: string; task?: string; priority?: 'high' }) {
    const assigner = this.agents.require(input.from);
    const target = this.#resolveAgent(input.to);
    if (!target) throw new Error(`没有叫「${input.to}」的助手`);
    if (target.id === assigner.id) throw new Error('不能给自己派活');
    const title = input.title.trim().slice(0, 80);
    const spec = input.spec.trim();
    if (!title || !spec) throw new Error('派活要写清 title（做什么）和 spec（要什么 + 验收标准）');
    const channel = input.task ? this.channels.list().find((c) => c.id === input.task || c.name === input.task) : undefined;
    const asg = this.assignments.create({ taskId: channel?.id, assignerId: assigner.id, assigneeId: target.id, title, spec });
    // 正文带编号：队友回话时引用它，验收才有据可查
    const text = `[派活 ${asg.id}] ${title}\n${spec}\n\n（「${assigner.name}」派的活，编号 ${asg.id}；只做 spec 里的范围。做完先自检：对照上面的验收标准逐条核、自己修好，再调 submit_selfcheck 提交自检证据，状态才会转「待验收」。）`;
    const r = this.mailbox.enqueue({
      sender: { kind: 'agent', agentId: assigner.id },
      recipientAgentIds: [target.id],
      text,
      expectsReply: true,
      priority: input.priority === 'high' ? 'high' : undefined,
      clientMessageId: `assign:${asg.id}`,
    });
    const dlv = r.deliveries[0];
    if (dlv) {
      this.assignments.setStatus(asg.id, 'todo', { deliveryId: dlv.id });
      // 派活时把发起方当前的副本目录一起带过去：整个任务在同一个隔离区里干
      const cwd = this.runtime.activeCwd(assigner.id);
      if (cwd) this.channels.inheritCwd(dlv.id, cwd);
    }
    this.runtime.arm();
    this.runtime.kick(target.id);
    return { id: asg.id, title: asg.title };
  }

  /** 验收：pass → 已收；reject → 打回（默认重新排队让对方改） */
  /** 本人提交自检结果：谁的活谁提交，主助手不能代提交 */
  submitSelfCheckForAgent(input: { from: string; id?: string; agent?: string; evidence?: string }) {
    const who = this.agents.require(input.from);
    let asg = input.id ? this.assignments.resolve(input.id) : undefined;
    if (!asg && input.agent) {
      const t = this.#resolveAgent(input.agent);
      if (!t) throw new Error(`没有叫「${input.agent}」的助手`);
      asg = this.assignments.listByAssignee(t.id, true).find((x) => x.status === 'selfcheck');
    }
    asg ??= this.assignments.listByAssignee(who.id, true).find((x) => x.status === 'selfcheck');
    if (!asg) throw new Error('没有要提交自检的活：用 team_status 看自己手上哪条在「自检中」');
    if (asg.assigneeId !== who.id) throw new Error(`《${asg.title}》不是你做的活，自检只能由被派的人提交`);
    const done = this.assignments.submitSelfCheck(asg.id, input.evidence ?? '');
    return { id: done.id, title: done.title, status: done.status };
  }

  reviewAssignment(input: { from: string; id?: string; agent?: string; verdict: 'pass' | 'reject'; note?: string; redo?: boolean }) {
    const reviewer = this.agents.require(input.from);
    let asg = input.id ? this.assignments.resolve(input.id) : undefined;
    if (!asg && input.agent) {
      const t = this.#resolveAgent(input.agent);
      if (!t) throw new Error(`没有叫「${input.agent}」的助手`);
      asg = this.assignments.latestInReview(t.id);
    }
    if (!asg) throw new Error('没找到待验收的活：先用 team_status 看谁交了活（只有"待验收"的才能验收）');
    if (asg.status === 'selfcheck') {
      throw new Error(`《${asg.title}》还在「自检中」：等对方自检并 submit_selfcheck 提交后再验收，不要抢在它自检期间插手或验收`);
    }
    if (asg.status !== 'review') throw new Error(`《${asg.title}》现在是「${asg.status}」，不在待验收状态`);
    if (input.verdict === 'pass') {
      const done = this.assignments.setStatus(asg.id, 'accepted', { note: input.note });
      return { id: asg.id, title: asg.title, status: done?.status ?? 'accepted', note: input.note };
    }
    const note = input.note?.trim() || '打回：没达到验收标准';
    // 自动学习（只提候选）：打回原因往往就是老板真正的验收标准，先记成待确认的规矩
    if (input.note?.trim()) this.learn.add({ agentId: asg.assigneeId, text: note, quote: note, source: '验收打回', sourceRef: asg.id });
    if (input.redo === false) {
      const done = this.assignments.setStatus(asg.id, 'rejected', { note });
      return { id: asg.id, title: asg.title, status: done?.status ?? 'rejected', note };
    }
    // 打回重做：新指令按正常顺序重新排队（不插队）
    const text = `[打回 ${asg.id}] ${asg.title}\n差在哪：${note}\n\n（「${reviewer.name}」验收没过，按上面改完再回话。）`;
    const r = this.mailbox.enqueue({
      sender: { kind: 'agent', agentId: reviewer.id },
      recipientAgentIds: [asg.assigneeId],
      text,
      expectsReply: true,
      clientMessageId: `redo:${asg.id}:${Date.now()}`,
    });
    const dlv = r.deliveries[0];
    const done = dlv ? this.assignments.rebind(asg.id, dlv.id, note) : this.assignments.setStatus(asg.id, 'todo', { note });
    this.runtime.arm();
    this.runtime.kick(asg.assigneeId);
    return { id: asg.id, title: asg.title, status: done?.status ?? 'todo', note };
  }

  /** 全员暂停（老板说"都停一下"）：正在跑的那一轮跑完，之后不再接新活 */
  holdTeam(input: { from: string; cancelQueued?: boolean; note?: string }) {
    const paused: string[] = [];
    let cancelled = 0;
    for (const a of this.agents.list()) {
      if (a.id === input.from) continue;
      this.mailbox.setPaused(a.id, true);
      paused.push(a.name);
      if (input.cancelQueued) {
        for (const d of this.mailbox.listDeliveries(a.id, ['queued'])) {
          if (this.mailbox.cancelQueued(a.id, d.id)) cancelled += 1;
        }
      }
    }
    return { paused, cancelled };
  }

  /** 全员继续 */
  resumeTeam(input: { from: string }) {
    this.runtime.arm();
    const resumed: string[] = [];
    for (const a of this.agents.list()) {
      if (a.id === input.from) continue;
      if (!this.mailbox.isPaused(a.id)) continue;
      this.mailbox.setPaused(a.id, false);
      resumed.push(a.name);
      this.runtime.kick(a.id);
    }
    return { resumed };
  }

  #emitAgents() {
    this.bus.emit({ type: 'agents-changed', agents: this.views() });
  }

  /** 全部插件声明的工具依赖（按 id 去重：多个插件要同一个 Blender 只装一次） */
  #toolRequirements(): import('../shared/types.js').ToolRequirement[] {
    const byId = new Map<string, import('../shared/types.js').ToolRequirement>();
    for (const p of this.plugins.list()) for (const r of p.requires ?? []) if (r?.id && !byId.has(r.id)) byId.set(r.id, r);
    return [...byId.values()];
  }

  /** 工具依赖状态快照（界面与安装进度都看这个） */
  toolStatus(): import('../shared/types.js').ToolStatusView[] {
    return this.toolchain.status(this.#toolRequirements());
  }

  #emitTools() {
    this.bus.emit({ type: 'tools-changed', tools: this.toolStatus() });
  }

  /** 插件装好后顺带把依赖工具装上（老板要的就是"选了插件，工具也一并装好"） */
  #installMissingTools(): void {
    for (const r of this.#toolRequirements()) {
      const st = this.toolchain.status([r])[0];
      if (st.state === 'ready' || st.state === 'installing') continue;
      void this.toolchain.install(r).then((done) => {
        this.log(`[工具链] ${done.name} ${done.state === 'ready' ? '就绪' : `未就绪：${done.error ?? '未知原因'}`}`);
      });
    }
  }

  #emitThreads(agentId: string) {
    this.bus.emit({ type: 'threads-changed', agentId, threads: this.agents.listThreads(agentId) });
  }

  /** 老板在界面里对某个队友的工作区跑一条命令（老板亲自执行，不过审批） */
  async #terminal(agentId: string, command: string, timeoutMs: number): Promise<{ runId: string; output: string; code: number | null }> {
    const agent = this.agents.require(agentId);
    const runId = `term-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const { spawn } = await import('node:child_process');
    return new Promise((resolve) => {
      const child = track(spawn(command, { cwd: agent.workspacePath, shell: true, windowsHide: true, env: { ...process.env, CI: '1' } }));
      let output = '';
      const push = (s: string, done: boolean) => {
        output += s;
        if (output.length > 200_000) output = output.slice(-200_000);
        this.bus.emit({ type: 'terminal-output', agentId, runId, chunk: s, done });
      };
      child.stdout.on('data', (d: Buffer) => push(d.toString('utf8'), false));
      child.stderr.on('data', (d: Buffer) => push(d.toString('utf8'), false));
      const timer = setTimeout(() => { child.kill(); push('\n（超时，已终止）', true); }, timeoutMs);
      child.on('error', (e) => { clearTimeout(timer); const m = `无法执行：${e.message}`; push(m, true); resolve({ runId, output: output + m, code: null }); });
      child.on('close', (code) => { clearTimeout(timer); push('', true); resolve({ runId, output, code }); });
    });
  }

  #onMailboxChanged(agentId: string) {
    // 事件里的正文要和 queue.list 对齐：否则前端收到事件后正文会被刷空，看着像"没刷新"
    const deliveries = this.mailbox.listDeliveries(agentId).map((d) => ({ ...d, message: this.mailbox.getMessage(d.messageId)?.text ?? '' }));
    this.bus.emit({ type: 'deliveries-changed', agentId, deliveries });
    this.bus.emit({ type: 'agents-changed', agents: this.views() });
    // 任务里的派发完成了 → 把结果写回任务
    this.channels.absorb();
    // 自动化任务跑完了 → 写一条备注到日程
    this.routines.absorb(agentId);
  }

  #parseResponse(body: Record<string, unknown>): PendingResponse {
    const out: PendingResponse = {};
    if (body.decision === 'accept' || body.decision === 'decline') out.decision = body.decision;
    if (body.skip === true) out.skip = true;
    if (body.answers && typeof body.answers === 'object' && !Array.isArray(body.answers)) {
      const a: Record<string, string[]> = {};
      for (const [k, v] of Object.entries(body.answers as Record<string, unknown>)) {
        a[k] = Array.isArray(v) ? v.map((x) => String(x)) : [String(v)];
      }
      out.answers = a;
    }
    // 建助手弹窗里选的接口/模型
    if (body.setup && typeof body.setup === 'object' && !Array.isArray(body.setup)) {
      const s = body.setup as Record<string, unknown>;
      const setup: { profile: string; model: string; newBaseUrl?: string; newApiKey?: string } = {
        profile: typeof s.profile === 'string' ? s.profile : '',
        model: typeof s.model === 'string' ? s.model : '',
      };
      if (typeof s.newBaseUrl === 'string' && s.newBaseUrl.trim()) setup.newBaseUrl = s.newBaseUrl.trim();
      if (typeof s.newApiKey === 'string' && s.newApiKey.trim()) setup.newApiKey = s.newApiKey.trim();
      out.setup = setup;
    }
    return out;
  }

  // ===== 流水线 =====
  /** 统一的流水线句柄：把"插件模块"和"旧桥接编排器"两种形状抹平 */
  #adapt(mod: PipelineModule | OrchestratorLike): PipelineHandle {
    const m = mod as Partial<PipelineModule> & Partial<OrchestratorLike> & { stages?: Array<{ id: string; name: string }> };
    const stages = m.stages ?? (this.orchestrator as (OrchestratorLike & { stageDefs?: Array<{ id: string; name: string }> }) | null)?.stageDefs ?? [];
    if (typeof m.runGame === 'function') {
      const o = m as OrchestratorLike;
      return { stages, start: (g) => o.runGame(g, { resume: false }), status: () => o.gameStatus(), continue: (x) => o.continueGame(x), drill: (id) => o.drill(id), tools: () => o.toolsStatus() };
    }
    const p = m as PipelineModule;
    return {
      stages,
      start: (g) => p.run(g, { resume: false }) as Promise<PipelineReport>,
      status: () => p.status() as PipelineReport,
      continue: (x) => p.continue(x) as Promise<PipelineReport>,
      drill: (id) => p.drill(id),
      tools: () => (typeof (m as { tools?: () => unknown }).tools === 'function' ? (m as { tools: () => unknown }).tools() : {}),
    };
  }

  async #loadPipeline(): Promise<PipelineHandle | null> {
    const root = this.settings.get().legacyBotRoot || this.legacyBotRoot;
    const plugin = this.plugins.list().find((p) => p.enabled && p.kind === 'pipeline');
    if (plugin) {
      // 插件启用却加载失败时如实报错，不拿旧桥接顶替——否则界面会显示"正常"，是骗人的
      if (this.pipelineHandle && this.#loadedPlugin === plugin.id && this.#loadedRoot === root) return this.pipelineHandle;
      try {
        const mod = await this.plugins.pipeline(plugin.id, { legacyBotRoot: root });
        this.pipelineMod = mod as typeof this.pipelineMod;
        this.orchestrator = null;
        this.#loadedPlugin = plugin.id;
        this.#loadedRoot = root;
        this.orchestratorError = null;
        this.pipelineHandle = this.#adapt(mod);
      } catch (e) {
        this.orchestratorError = `插件「${plugin.name}」加载失败：${(e as Error).message}`;
        this.pipelineHandle = null;
        this.#loadedPlugin = '';
      }
      return this.pipelineHandle;
    }
    if (this.orchestrator && this.#loadedRoot === root) {
      this.pipelineHandle = this.#adapt(this.orchestrator);
      return this.pipelineHandle;
    }
    try {
      this.orchestrator = await loadOrchestrator(root);
      this.#loadedRoot = root;
      this.#loadedPlugin = '';
      this.orchestratorError = null;
      this.pipelineHandle = this.#adapt(this.orchestrator);
    } catch (e) {
      this.orchestratorError = (e as Error).message;
      this.orchestrator = null;
      this.pipelineHandle = null;
    }
    return this.pipelineHandle;
  }
  #loadedRoot = '';
  #loadedPlugin = '';
  private pipelineHandle: PipelineHandle | null = null;

  #pipelineView(r: PipelineReport | { error: string }): PipelineView {
    if (!('stages' in r)) {
      // 旧编排器只在"还没有记录"时返回 error：这不是故障，是"未开始"，给出空阶段表
      const err = r.error ?? '';
      const idle = /还没有/.test(err);
      const defs = this.pipelineHandle?.stages ?? [];
      return { outcome: idle ? 'idle' : 'error', stages: defs.map((s) => ({ id: s.id, name: s.name, status: 'pending' })), pending: null, waivers: [], ohmygame: '', error: idle ? undefined : err };
    }
    const rr = r;
    const p = rr.pending ?? null;
    return {
      outcome: rr.outcome ?? 'in-progress',
      goal: rr.goal,
      gameDir: rr.gameDir,
      stages: rr.stages ?? [],
      waivers: rr.waivers ?? [],
      ohmygame: rr.ohmygame ?? '',
      error: rr.error,
      pending: p
        ? {
            kind: p.kind,
            stageName: p.stageName,
            ask: p.ask,
            questions: p.questions,
            blocking: (p as { blocking?: Array<{ name: string; reason: string }> }).blocking,
          }
        : null,
    } as PipelineView;
  }

  // ===== 唯一入口 =====
  async handle(method: ApiMethod, args: unknown[] = []): Promise<unknown> {
    switch (method) {
      case 'agents.list':
        return this.views();
      case 'agents.create': {
        const a = (args[0] ?? {}) as Record<string, unknown>;
        const s = this.settings.get();
        const ws = asOptionalString(a.workspacePath, 1_000);
        const kind: 'assistant' | 'bot' = a.kind === 'bot' ? 'bot' : 'assistant';
        const provider = isProviderId(a.provider) ? (a.provider as ProviderId) : s.defaultProvider;
        if (kind === 'bot' && (provider === 'direct' || provider === 'local')) {
          throw new Error('Bot 要选一个 CLI 驱动（WorkBuddy / Trae / Claude / Codex / OpenCode / 千问办公），不能选内置接口或本地模型');
        }
        const input: CreateAgentInput = {
          name: asString(a.name ?? '新队友', 80),
          kind,
          title: asOptionalString(a.title, 120),
          description: asOptionalString(a.description, 2_000),
          instructions: asOptionalString(a.instructions, 20_000),
          provider,
          model: asOptionalString(a.model, 200) ?? s.defaultModel,
          profileId: asOptionalString(a.profileId, 64) ?? (isProviderId(a.provider) && a.provider !== 'direct' ? undefined : s.activeDirectProfile || undefined),
          reasoningEffort: asOptionalString(a.reasoningEffort, 40),
          access: isAccessLevel(a.access) ? (a.access as AgentConfig['access']) : 'ask',
          additionalFolders: Array.isArray(a.additionalFolders) ? asStringArray(a.additionalFolders) : [],
          allowAutomation: a.allowAutomation === true,
          // 老板在"创建助手"里选的工作空间：必须尊重，不能落回数据目录
          workspacePath: ws ? path.resolve(ws) : undefined,
          contextBudgetChars: a.contextBudgetChars === undefined || a.contextBudgetChars === null ? undefined : Number(a.contextBudgetChars),
          compactTriggerChars: a.compactTriggerChars === undefined || a.compactTriggerChars === null ? undefined : Number(a.compactTriggerChars),
          maxToolRounds: a.maxToolRounds === undefined || a.maxToolRounds === null ? undefined : Number(a.maxToolRounds),
          autoContinue: a.autoContinue === true,
        };
        const created = this.agents.create(input);
        this.#emitAgents();
        return created;
      }
      case 'agents.update': {
        const id = asString(args[0], 200);
        const a = (args[1] ?? {}) as Record<string, unknown>;
        const patch: Record<string, unknown> = {};
        if (a.name !== undefined) patch.name = asString(a.name, 80);
        if (a.title !== undefined) patch.title = asOptionalString(a.title, 120);
        if (a.description !== undefined) patch.description = asOptionalString(a.description, 2_000);
        if (a.instructions !== undefined) patch.instructions = asOptionalString(a.instructions, 20_000);
        if (a.provider !== undefined) {
          if (!isProviderId(a.provider)) throw new Error('provider 不合法');
          patch.provider = a.provider;
        }
        if (a.model !== undefined) patch.model = asOptionalString(a.model, 200) ?? '';
        if (a.profileId !== undefined) patch.profileId = asOptionalString(a.profileId, 64) ?? undefined;
        if (a.reasoningEffort !== undefined) patch.reasoningEffort = asOptionalString(a.reasoningEffort, 40);
        if (a.access !== undefined) {
          if (!isAccessLevel(a.access)) throw new Error('access 不合法');
          patch.access = a.access;
        }
        if (a.additionalFolders !== undefined) patch.additionalFolders = asStringArray(a.additionalFolders);
        if (a.plugins !== undefined) patch.plugins = asStringArray(a.plugins);
        if (a.allowAutomation !== undefined) patch.allowAutomation = a.allowAutomation === true;
        if (a.pinned !== undefined) patch.pinned = a.pinned === true;
        if (a.muted !== undefined) patch.muted = a.muted === true;
        if (a.hidden !== undefined) patch.hidden = a.hidden === true;
        if (a.unread !== undefined) patch.unread = a.unread === true;
        if (a.groupId !== undefined) patch.groupId = a.groupId === null ? null : asOptionalString(a.groupId, 200) ?? null;
        // 上下文预算覆盖：null = 清除单独设置（回退跟全局）；数字/数字字符串 = 设置。合法性由 agents.update 归一化
        if (a.contextBudgetChars !== undefined) patch.contextBudgetChars = a.contextBudgetChars === null ? null : Number(a.contextBudgetChars);
        // 压缩触发线覆盖：同预算一样放行（0.3.17 的教训：不在白名单里就会悄悄丢）
        if (a.compactTriggerChars !== undefined) patch.compactTriggerChars = a.compactTriggerChars === null ? null : Number(a.compactTriggerChars);
        // 每段步数上限覆盖 + 自动续跑开关：一次放行，别再犯 0.3.17 的错
        if (a.maxToolRounds !== undefined) patch.maxToolRounds = a.maxToolRounds === null ? null : Number(a.maxToolRounds);
        if (a.autoContinue !== undefined) patch.autoContinue = a.autoContinue === true;
        const updated = this.agents.update(id, patch);
        // 档位变了：正在等的审批立刻按新档位结算，别让老板"给了权限还要再点一次"
        if (patch.access !== undefined) this.#settleApprovalsByAccess(updated);
        // 只改置顶/静音/隐藏/未读/分组/权限档位时，不能清 provider 会话（否则上下文被无谓重置）
        // 权限档位跟模型会话无关，切一下"全权"就把聊天上下文清掉，等于人为制造断片
        const metaOnly = Object.keys(patch).every((k) => ['pinned', 'muted', 'hidden', 'unread', 'groupId', 'access', 'plugins', 'contextBudgetChars', 'compactTriggerChars', 'maxToolRounds', 'autoContinue'].includes(k));
        if (!metaOnly) this.agents.clearSessions(this.agents.ensureThread(id));
        this.#emitAgents();
        return updated;
      }
      case 'agents.workspace.change': {
        // 换工作区：把助手自己的文件（记忆/技能/插件）复制过去，旧目录保留不删，老板后悔还能找回
        const id = asString(args[0], 200);
        const to = path.resolve(asString(args[1], 1_000));
        const moveFiles = args[2] !== false;
        const a = this.agents.require(id);
        if (path.resolve(a.workspacePath) === to) return a;
        if (fs.existsSync(to) && !fs.statSync(to).isDirectory()) throw new Error(`不是文件夹：${to}`);
        fs.mkdirSync(to, { recursive: true });
        if (moveFiles) {
          // 先把老版本散在根目录的记忆/技能/插件收进 .botstudio，再整份带过去
          this.agents.ensureWorkspace(a);
          const src = path.join(a.workspacePath, AGENT_DIR);
          const dst = path.join(to, AGENT_DIR);
          if (fs.existsSync(src) && !fs.existsSync(dst)) {
            fs.cpSync(src, dst, { recursive: true, filter: (p) => !/[\\/]\.(deleted|removed)([\\/]|$)/.test(p) });
          }
        }
        const updated = this.agents.update(id, { workspacePath: to });
        this.#emitAgents();
        return updated;
      }
      case 'agents.duplicate': {
        const copy = this.agents.duplicate(asString(args[0], 200));
        this.#emitAgents();
        return copy;
      }
      case 'agents.groups.list':
        return this.agents.listGroups();
      case 'agents.groups.create':
        this.#emitAgents();
        return this.agents.createGroup(asString(args[0], 60));
      case 'agents.groups.rename': {
        const g = this.agents.renameGroup(asString(args[0], 200), asString(args[1], 60));
        this.#emitAgents();
        return g;
      }
      case 'agents.groups.delete': {
        this.agents.deleteGroup(asString(args[0], 200));
        this.#emitAgents();
        return this.agents.listGroups();
      }
      case 'agents.delete': {
        const id = asString(args[0], 200);
        if (this.runtime.isRunning(id)) this.runtime.interrupt(id);
        for (const r of this.routines.list(id)) this.routines.delete(r.id);
        this.mcp.closeAgent(id);
        this.agents.delete(id);
        this.channels.prune();
        this.#emitAgents();
        return { ok: true };
      }
      case 'agents.memory.get': {
        const agent = this.agents.require(asString(args[0], 200));
        return { path: this.knowledge.memoryPath(agent), content: this.knowledge.getMemory(agent) };
      }
      case 'agents.memory.set': {
        const agent = this.agents.require(asString(args[0], 200));
        const content = asString(args[1], 200_000);
        this.knowledge.setMemory(agent, content);
        this.db.dispatch('agent', agent.id, 'memory-updated', { bytes: content.length });
        return { ok: true };
      }
      case 'agents.skills.list':
        return this.knowledge.listSkills(this.agents.require(asString(args[0], 200)));
      case 'agents.skills.read':
        return this.knowledge.readSkill(this.agents.require(asString(args[0], 200)), asString(args[1], 80));
      case 'agents.skills.write': {
        const agent = this.agents.require(asString(args[0], 200));
        const name = asString(args[1], 80).trim();
        const content = asString(args[2], 500_000);
        const existed = this.knowledge.listSkills(agent).some((s) => s.name === name);
        const f = this.knowledge.writeSkill(agent, name, content);
        this.db.dispatch('agent', agent.id, existed ? 'skill-updated' : 'skill-created', { name });
        return f;
      }
      case 'agents.skills.delete': {
        const agent = this.agents.require(asString(args[0], 200));
        const name = asString(args[1], 80).trim();
        this.knowledge.deleteSkill(agent, name);
        this.db.dispatch('agent', agent.id, 'skill-deleted', { name });
        return { ok: true };
      }
      case 'threads.list':
        return this.agents.listThreads(asString(args[0], 200));
      case 'threads.create': {
        const id = asString(args[0], 200);
        this.agents.require(id);
        // 不再先 ensureThread（那会额外建一条空的"主对话"，点一次新对话多一条）
        const t = this.agents.createThread(id, asOptionalString(args[1], 60) ?? '新对话');
        this.#emitThreads(id);
        return t;
      }
      case 'threads.delete': {
        const r = this.agents.deleteThread(asString(args[0], 200));
        this.#emitThreads(r.agentId);
        return r.threads;
      }
      case 'chat.items': {
        const id = asString(args[0], 200);
        const threadId = args[1] ? asString(args[1], 200) : undefined;
        this.agents.require(id);
        // 同一条回答在内存和库里各有一份（同 id）：内存版带 turnId（显示态=分段+回合收尾），
        // 库里版是整轮全文（不带 turnId）。两份都返回的话，切走助手/线程再切回来会
        // "整体替换"进列表、同 id 不去重（App.tsx 换范围路径），同内容渲染两遍（0.3.24 老板真机实锤）。
        // 内存版在就优先内存版，库里副本压掉；重启后内存清空，库里全文版自然回来（设计内降级）。
        const liveItems = this.runtime.listChatItems(id, threadId);
        const liveIds = new Set(liveItems.map((x) => x.id));
        const msgs = this.mailbox.listMessages(id, 300, threadId)
          .filter((m) => !liveIds.has(m.id))
          .map(
          (m): ChatItem => ({ id: m.id, kind: 'message', author: m.author, senderAgentId: m.senderAgentId, text: m.text, at: m.at, attachments: m.attachments, replyToMessageId: m.replyToMessageId } as ChatItem),
        );
        return [...msgs, ...liveItems].sort((a, b) => a.at.localeCompare(b.at));
      }
      case 'chat.send': {
        const a = (args[0] ?? {}) as Record<string, unknown>;
        const ids = asStringArray(a.recipientAgentIds, 16);
        const text = asString(a.text, 100_000);
        const files = Array.isArray(a.attachments) && a.attachments.length ? asStringArray(a.attachments, 16) : [];
        if (!text.trim() && !files.length) throw new Error('消息不能为空');
        const threadId = asOptionalString(a.threadId, 200);
        const attachments = files.length ? this.transfers.importFiles(undefined, files) : undefined;
        const r = this.mailbox.enqueue({ sender: { kind: 'user' }, recipientAgentIds: ids, text, threadId, expectsReply: a.expectsReply === true, replyToMessageId: asOptionalString(a.replyToMessageId, 200), attachments, front: a.front === true });
        // 自动学习（只提候选）：老板这句话要是在纠偏，就记成待确认的规矩
        for (const id of ids) this.#learnFromUserMessage(id, text, threadId);
        // 任务隔离副本：老板直接跟任务负责人说话时，这一轮就在任务的副本里干（副本建不出来就按原目录，不硬来）
        for (const id of ids) {
          const cwd = await this.channels.isolateForAgent(id);
          if (!cwd) continue;
          for (const d of r.deliveries) if (d.recipientAgentId === id) this.channels.inheritCwd(d.id, cwd);
        }
        // 老板发话 = 授权开跑：把一直按着没动的队列放出来（重启后不会自己动）
        this.runtime.arm();
        // 插队：新消息排到队首；如果这个助手正在跑，先停掉当前回合，让新指令立刻接上。
        // 上下文不丢：历史仍从消息表重建，被中断的那一轮回答也会以"已中断"落库。
        if (a.front === true) {
          for (const id of ids) {
            const queued = this.mailbox.listDeliveries(id, ['queued']);
            const mine = queued.filter((d) => r.deliveries.some((x) => x.id === d.id));
            const rest = queued.filter((d) => !r.deliveries.some((x) => x.id === d.id));
            if (mine.length) this.mailbox.reorder(id, [...mine, ...rest].map((d) => d.id));
            if (this.runtime.isRunning(id)) this.runtime.interrupt(id, '老板插队打断');
          }
        }
        for (const id of ids) this.runtime.kick(id);
        return r;
      }
      case 'chat.interrupt': {
        const id = asString(args[0], 200);
        const r = this.runtime.stopOne(id, '老板按停');
        return { interrupted: r.interrupted, cancelled: r.cancelled };
      }
      case 'chat.stopAll': {
        const a = (args[0] ?? {}) as Record<string, unknown>;
        const mainId = asString(a.mainAgentId, 200);
        return this.runtime.stopAll(mainId);
      }
      case 'terminal.run': {
        const id = asString(args[0], 200);
        const command = asString(args[1], 4_000);
        if (!command.trim()) throw new Error('命令不能为空');
        return this.#terminal(id, command, Math.min(600_000, Math.max(1_000, Number(args[2]) || this.settings.get().commandTimeoutMs)));
      }
      case 'routines.list':
        return this.routines.list(args[0] ? asString(args[0], 200) : undefined);
      case 'routines.save': {
        const a = (args[0] ?? {}) as Record<string, unknown>;
        return this.routines.save({
          id: asOptionalString(a.id, 200),
          agentId: asString(a.agentId, 200),
          name: asOptionalString(a.name, 80) ?? '定时任务',
          prompt: asString(a.prompt, 20_000),
          cron: asString(a.cron, 100),
          enabled: a.enabled !== false,
          isolated: a.isolated === true,
        });
      }
      case 'routines.delete': {
        this.routines.delete(asString(args[0], 200));
        return { ok: true };
      }
      case 'routines.runNow': {
        this.runtime.arm();
        await this.routines.runNow(asString(args[0], 200));
        return { ok: true };
      }
      case 'routines.calendar':
        return this.routines.calendar(asString(args[0], 40), asString(args[1], 40));
      case 'routines.runs':
        return this.routines.runs(asString(args[0], 200), typeof args[1] === 'number' ? args[1] : 50);
      case 'queue.list': {
        const id = asString(args[0], 200);
        return this.mailbox.listDeliveries(id).map((d) => ({ ...d, message: this.mailbox.getMessage(d.messageId)?.text ?? '' }));
      }
      case 'queue.cancel': {
        const id = asString(args[0], 200);
        const deliveryId = asString(args[1], 200);
        return { ok: this.mailbox.cancelQueued(id, deliveryId) };
      }
      case 'queue.reorder': {
        const id = asString(args[0], 200);
        this.mailbox.reorder(id, asStringArray(args[1], 500));
        return { ok: true };
      }
      case 'queue.pause': {
        const id = asString(args[0], 200);
        const paused = args[1] === true;
        this.mailbox.setPaused(id, paused);
        if (!paused) {
          this.runtime.arm();
          this.runtime.kick(id);
        }
        return { ok: true };
      }
      case 'assignments.list': {
        const ids = Array.isArray(args[0]) ? asStringArray(args[0], 64) : undefined;
        return this.assignments.list(ids, 200);
      }
      case 'pending.list':
        return this.runtime.listPending(args[0] ? asString(args[0], 200) : undefined);
      case 'pending.respond': {
        const requestId = asString(args[0], 200);
        const body = (args[1] ?? {}) as Record<string, unknown>;
        this.runtime.respond(requestId, this.#parseResponse(body), { owner: true });
        return { ok: true };
      }
      case 'providers.probe': {
        const out: Record<string, { available: boolean; reason?: string }> = {};
        for (const [k, p] of Object.entries(this.runtime.providers)) out[k] = await p.probe();
        return out;
      }
      case 'providers.testDirect': {
        // 首次向导用：只测"这个地址+密钥能不能用"，不写设置（用户点下一步才存）
        const p = (args[0] ?? {}) as { baseUrl?: unknown; apiKey?: unknown };
        const baseUrl = asString(p.baseUrl, 300).trim().replace(/\/$/, '');
        const apiKey = asString(p.apiKey, 300).trim();
        if (!/^https?:\/\//i.test(baseUrl)) throw new Error('接口地址要以 http:// 或 https:// 开头');
        try {
          const r = await httpFetch(`${baseUrl}/models`, {
            headers: authHeaders(apiKey),
            signal: AbortSignal.timeout(10_000),
          });
          if (!r.ok) {
            const body = await r.text().catch(() => '');
            return { ok: false, error: `服务商返回 ${r.status}${body ? `：${body.slice(0, 120)}` : ''}` };
          }
          const j = (await r.json()) as { data?: Array<{ id?: string }> };
          const models = (j.data ?? []).map((m) => String(m.id ?? '')).filter(Boolean).slice(0, 50);
          if (!models.length) return { ok: false, error: '能连上，但这个地址没返回任何模型' };
          return { ok: true, models };
        } catch (e) {
          return { ok: false, error: `连不上：${fetchFailureText(e).slice(0, 200)}` };
        }
      }
      case 'providers.testModel': {
        // 真的用这个模型跑一句话：能回答才算通（只测连通与模型名，不做工具调用）
        const a = (args[0] ?? {}) as { provider?: unknown; profileId?: unknown; baseUrl?: unknown; apiKey?: unknown; model?: unknown };
        const provider = asOptionalString(a.provider, 40) || 'direct';
        const model = (asOptionalString(a.model, 200) ?? '').trim();
        if (!model) throw new Error('先选一个模型');
        if (provider !== 'direct' && provider !== 'local') {
          // 命令行驱动没法做"无副作用的一句话测试"：只如实报安装/启动探测结果
          const p = this.runtime.providers[provider as ProviderId];
          if (!p) throw new Error('没有这个服务商');
          const probe = await p.probe();
          return { ok: probe.available, error: probe.available ? undefined : probe.reason, note: '命令行驱动只测了安装/能否启动；真正跑通请在对话里发一句试试' };
        }
        const s = this.settings.get();
        const pid = asOptionalString(a.profileId, 64) ?? '';
        const prof = pid ? s.directProfiles.find((x) => x.id === pid) : undefined;
        const allProf = s.directProfiles ?? [];
        const localProf =
          provider === 'local'
            ? (prof ??
              allProf.find((x) => isLocalEndpoint(x.baseUrl) && model && x.model === model) ??
              allProf.find((x) => isLocalEndpoint(x.baseUrl)) ??
              (s.modelServers ?? []).map((u) => ({ baseUrl: u, apiKey: '', model: '', id: '', name: '' }))[0])
            : prof;
        const baseUrl = (asOptionalString(a.baseUrl, 2_000) || localProf?.baseUrl || (provider === 'local' ? 'http://127.0.0.1:11434/v1' : s.directBaseUrl) || '').replace(/\/+$/, '');
        const apiKey = asOptionalString(a.apiKey, 2_000) || localProf?.apiKey || (provider === 'local' ? '' : s.directApiKey) || '';
        if (!baseUrl) throw new Error('先填接口地址（本机 Ollama 是 http://127.0.0.1:11434/v1）');
        if (!/^https?:\/\//i.test(baseUrl)) throw new Error('接口地址要以 http:// 或 https:// 开头');
        const started = Date.now();
        let r: Response;
        try {
          r = await httpFetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders(apiKey) },
            body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 8, stream: false }),
            signal: AbortSignal.timeout(30_000),
          });
        } catch (e) {
          return { ok: false, error: `连不上 ${baseUrl}（${fetchFailureText(e)}）。确认服务开着、地址对不对（Ollama 一般以 /v1 结尾）。` };
        }
        const latencyMs = Date.now() - started;
        if (!r.ok) {
          const body = await r.text().catch(() => '');
          return { ok: false, latencyMs, error: `模型接口返回 HTTP ${r.status}${body ? `：${body.slice(0, 200)}` : ''}` };
        }
        const j = (await r.json()) as { choices?: Array<{ message?: { content?: string } }> };
        if (!j.choices?.length) return { ok: false, latencyMs, error: '接口有响应但没返回任何回答（多半是模型名不对）' };
        return { ok: true, latencyMs, sample: (j.choices[0]?.message?.content ?? '').slice(0, 80) };
      }
      case 'providers.catalog': {
        const cat = { ...this.runtime.providers } as unknown as Record<string, import('./catalogTypes.js').CatalogEntry>;
        // Codex 的 status 在没装时会去起进程；只在探测为"已安装"时调用，Catalog 内部已按 probe 结果判断
        return new Catalog({ settings: () => this.settings.get(), providers: cat }).status(Boolean(args[0]));
      }
      case 'customAssistants.run': {
        const id = asString(args[0], 64);
        const prompt = asString(args[1], 20_000);
        const item = this.settings.get().customAssistants.find((x) => x.id === id);
        if (!item) throw new Error('没找到这个自定义助手（可能已经被删除）');
        if (item.kind === 'acp') {
          const r = await runAcp(item.command, `${CORE_DISCIPLINE}\n\n${prompt}`, process.cwd());
          return { ok: r.ok, stdout: r.text, stderr: r.error ?? '', code: r.ok ? 0 : 1, command: item.command };
        }
        const r = await runCustomAssistant(item.command, prompt);
        return { ...r, command: item.command };
      }
      case 'profiles.save': {
        const input = (args[0] ?? {}) as { id?: unknown; name?: unknown; baseUrl?: unknown; apiKey?: unknown; model?: unknown };
        const cur = this.settings.get();
        const list = [...cur.directProfiles];
        const id = typeof input.id === 'string' && input.id ? input.id : newId('prof');
        const item = {
          id,
          name: String(input.name ?? '接口').slice(0, 60),
          baseUrl: String(input.baseUrl ?? '').slice(0, 2_000),
          apiKey: String(input.apiKey ?? '').slice(0, 2_000),
          model: String(input.model ?? '').slice(0, 200),
        };
        const i = list.findIndex((p) => p.id === id);
        if (i >= 0) list[i] = item; else list.push(item);
        const next = this.settings.set({ directProfiles: list, activeDirectProfile: cur.activeDirectProfile || id });
        return next.directProfiles;
      }
      case 'profiles.activate': {
        const id = asString(args[0], 64);
        const cur = this.settings.get();
        const p = cur.directProfiles.find((x) => x.id === id);
        if (!p) throw new Error('没有这个接口');
        this.settings.set({ activeDirectProfile: p.id, directBaseUrl: p.baseUrl, directApiKey: p.apiKey, directModel: p.model });
        return this.settings.get().directProfiles;
      }
      case 'profiles.models': {
        // 列出某一条接口真实可用的模型（不切换启用项，只查询）
        const id = asOptionalString(args[0], 64) ?? '';
        const s = this.settings.get();
        const p = id ? s.directProfiles.find((x) => x.id === id) : undefined;
        const baseUrl = (p?.baseUrl || s.directBaseUrl || '').replace(/\/$/, '');
        const apiKey = p?.apiKey || s.directApiKey;
        if (!baseUrl) throw new Error('这条接口还没填地址');
        const r = await httpFetch(`${baseUrl}/models`, { headers: authHeaders(apiKey), signal: AbortSignal.timeout(15_000) });
        if (!r.ok) throw new Error(`接口返回 HTTP ${r.status}`);
        const j = (await r.json()) as { data?: Array<{ id?: string }> };
        return (j.data ?? []).map((m) => String(m.id ?? '')).filter(Boolean);
      }
      case 'profiles.remove': {
        const id = asString(args[0], 64);
        const cur = this.settings.get();
        const list = cur.directProfiles.filter((x) => x.id !== id);
        const active = cur.activeDirectProfile === id ? (list[0]?.id ?? '') : cur.activeDirectProfile;
        this.settings.set({ directProfiles: list, activeDirectProfile: active });
        if (active) {
          const p = list.find((x) => x.id === active);
          if (p) this.settings.set({ directBaseUrl: p.baseUrl, directApiKey: p.apiKey, directModel: p.model });
        }
        return this.settings.get().directProfiles;
      }
      case 'kb.list': {
        const agent = this.agents.get(asString(args[0], 60));
        if (!agent) throw new Error('找不到这个助手');
        return this.kb.list(agent.workspacePath);
      }
      case 'kb.write': {
        const agent = this.agents.get(asString(args[0], 60));
        if (!agent) throw new Error('找不到这个助手');
        const body = (args[1] ?? {}) as { title?: unknown; body?: unknown; tags?: unknown };
        return this.kb.write(agent.workspacePath, { title: String(body.title ?? ''), body: String(body.body ?? ''), tags: body.tags });
      }
      case 'kb.remove': {
        const agent = this.agents.get(asString(args[0], 60));
        if (!agent) throw new Error('找不到这个助手');
        return { ok: this.kb.remove(agent.workspacePath, asString(args[1], 120)) };
      }
      case 'acpRegistry.list': {
        return listAcpAgents(Boolean(args[0]));
      }
      case 'profile.get': {
        return this.#profile();
      }
      case 'localModels.detect': {
        return detectLocalServers(this.settings.get().modelServers);
      }
      case 'providers.action': {
        const id = asString(args[0], 60);
        const action = asString(args[1], 40);
        return this.#providerAction(id, action);
      }
      case 'settings.get': {
        const s = this.settings.get();
        return { ...s, automationRunning: this.automation.running, automationTokenFile: path.join(this.paths.dataDir, 'automation', 'token') };
      }
      case 'settings.set': {
        const before = this.settings.get();
        const next = this.settings.set((args[0] ?? {}) as Record<string, unknown>);
        // 代理设置改了立刻生效：后面所有出网请求都按新的走
        configureNet({ mode: next.proxyMode, url: next.proxyUrl });
        setExtraPaths([...next.agentFolders, this.toolchain.binDir]);
        if (next.automationPort !== before.automationPort) this.#writeBrowserMcpConfig();
        if (String(before.enabledPlugins) !== String(next.enabledPlugins)) {
          this.plugins.forget();
          this.pipelineHandle = null;
          this.orchestrator = null;
          this.#loadedPlugin = '';
          this.bus.emit({ type: 'plugins-changed', plugins: this.plugins.list() });
        }
        await this.automation.sync();
        this.#writeBrowserMcpConfig();
        await this.#loadPipeline();
        this.bus.emit({ type: 'pipeline-changed' });
        return next;
      }
      case 'pipeline.status': {
        const o = await this.#loadPipeline();
        if (!o) return this.#pipelineView({ error: this.orchestratorError ?? '流水线不可用' });
        return this.#pipelineView(o.status());
      }
      case 'pipeline.start': {
        const o = await this.#loadPipeline();
        if (!o) return this.#pipelineView({ error: this.orchestratorError ?? '流水线不可用' });
        const r = await o.start(asString(args[0], 10_000));
        this.bus.emit({ type: 'pipeline-changed' });
        return this.#pipelineView(r);
      }
      case 'pipeline.continue': {
        const o = await this.#loadPipeline();
        if (!o) return this.#pipelineView({ error: this.orchestratorError ?? '流水线不可用' });
        const a = (args[0] ?? {}) as Record<string, unknown>;
        const r = await o.continue({ answer: asOptionalString(a.answer, 10_000) ?? '', decision: a.decision === 'no' ? 'no' : 'yes' });
        this.bus.emit({ type: 'pipeline-changed' });
        return this.#pipelineView(r);
      }
      case 'pipeline.drill': {
        const o = await this.#loadPipeline();
        if (!o) return { error: this.orchestratorError ?? '流水线不可用' };
        return o.drill(asString(args[0], 200));
      }
      case 'pipeline.tools': {
        const o = await this.#loadPipeline();
        if (!o) return { error: this.orchestratorError ?? '流水线不可用' };
        return o.tools();
      }
      case 'plugins.list':
        return this.plugins.list();
      case 'plugins.set': {
        const id = asString(args[0], 200);
        const enabled = args[1] === true;
        const p = this.plugins.set(id, enabled);
        this.plugins.forget(id);
        this.pipelineHandle = null;
        this.orchestrator = null;
        this.#loadedPlugin = '';
        await this.#loadPipeline();
        const list = this.plugins.list();
        this.bus.emit({ type: 'plugins-changed', plugins: list });
        this.bus.emit({ type: 'pipeline-changed' });
        return p;
      }
      case 'plugins.skill': {
        const id = asString(args[0], 200);
        const name = asString(args[1], 200);
        return { name: `${id}:${name}`, content: this.plugins.readSkill(id, name) };
      }
      case 'plugins.agent.list': {
        const agent = this.agents.require(asString(args[0], 200));
        return {
          available: this.plugins.availableForAgent(agent.workspacePath),
          joined: this.plugins.listForAgent(agent.workspacePath),
        };
      }
      case 'plugins.agent.join': {
        const agent = this.agents.require(asString(args[0], 200));
        const pluginId = asString(args[1], 200);
        const view = this.plugins.joinAgent(agent.workspacePath, pluginId);
        const cur = agent.plugins ?? [];
        if (!cur.includes(pluginId)) this.agents.update(agent.id, { plugins: [...cur, pluginId] });
        this.#emitAgents();
        return view;
      }
      case 'plugins.agent.remove': {
        const agent = this.agents.require(asString(args[0], 200));
        const pluginId = asString(args[1], 200);
        this.plugins.leaveAgent(agent.workspacePath, pluginId);
        this.agents.update(agent.id, { plugins: (agent.plugins ?? []).filter((x) => x !== pluginId) });
        this.#emitAgents();
        return { ok: true };
      }
      case 'plugins.reload': {
        this.plugins.forget();
        this.pipelineHandle = null;
        this.orchestrator = null;
        this.#loadedPlugin = '';
        await this.#loadPipeline();
        const list = this.plugins.list();
        this.bus.emit({ type: 'plugins-changed', plugins: list });
        this.bus.emit({ type: 'pipeline-changed' });
        return list;
      }
      case 'plugins.market.list':
        return this.market.list();
      case 'plugins.market.install': {
        const p = await this.market.install(asString(args[0], 200));
        const list = this.plugins.list();
        this.bus.emit({ type: 'plugins-changed', plugins: list });
        this.#installMissingTools();
        return p;
      }
      /** 从本地文件夹安装（更新同 id 也行）：加插件不用重新打包发版 */
      case 'plugins.install': {
        const p = this.plugins.install(asString(args[0], 2_000));
        const list = this.plugins.list();
        this.bus.emit({ type: 'plugins-changed', plugins: list });
        this.log(`[插件] 已从本地安装 ${p.id} v${p.version}`);
        this.#installMissingTools();
        return p;
      }
      case 'plugins.dir':
        return { dir: path.join(this.paths.dataDir, 'plugins') };
      /** 插件依赖的工具状态（没装 / 下载中 / 装好 / 失败） */
      case 'plugins.tools':
        return this.toolStatus();
      case 'plugins.tool.install': {
        const id = asString(args[0], 200);
        const req = this.#toolRequirements().find((r) => r.id === id);
        if (!req) throw new Error(`没有这个工具依赖：${id}（先装声明它的插件）`);
        return this.toolchain.install(req);
      }
      case 'templates.list':
        return this.templates.list();
      case 'templates.save':
        return this.templates.save((args[0] ?? {}) as Record<string, unknown>);
      case 'templates.remove': {
        this.templates.remove(asString(args[0], 200));
        return this.templates.list();
      }
      case 'channels.list':
        return this.channels.list();
      case 'channels.create':
        return this.channels.create((args[0] ?? {}) as Record<string, unknown>);
      case 'channels.update': {
        const id = asString(args[0], 200);
        return this.channels.update(id, (args[1] ?? {}) as Record<string, unknown>);
      }
      case 'channels.delete': {
        this.channels.remove(asString(args[0], 200));
        return this.channels.list();
      }
      case 'channels.messages':
        return this.channels.messages(asString(args[0], 200), typeof args[1] === 'number' ? args[1] : 200);
      case 'channels.send': {
        const a = (args[0] ?? {}) as Record<string, unknown>;
        this.runtime.arm();
        return this.channels.send(asString(a.channelId, 200), asString(a.text, 20_000), asOptionalString(a.mentionAgentId, 200));
      }
      case 'channels.clear': {
        const id = asString(args[0], 200);
        this.channels.clear(id);
        return this.channels.messages(id);
      }
      case 'channels.compress':
        return this.channels.compress(asString(args[0], 200));
      case 'worktrees.list':
        return this.worktrees.list(asString(args[0], 200));
      case 'worktrees.ensure':
        return this.worktrees.ensure(asString(args[0], 200));
      case 'worktrees.remove':
        return this.worktrees.remove(asString(args[0], 200), asOptionalString(args[1], 1_000));
      case 'worktrees.session':
        return this.worktrees.diffForAgent(asString(args[0], 200));
      case 'worktrees.session.remove':
        return this.worktrees.removeForAgent(asString(args[0], 200)).then(() => ({ ok: true }));
      case 'worktrees.session.merge':
        return this.worktrees.mergeForAgent(asString(args[0], 200));
      case 'tasks.diff':
        return this.worktrees.diff(asString(args[0], 200));
      case 'diff.notes.list':
        return this.worktrees.notes(asString(args[0], 200));
      case 'diff.notes.add':
        return this.worktrees.addNote((args[0] ?? {}) as Record<string, unknown>);
      case 'diff.notes.remove':
        return this.worktrees.removeNote(asString(args[0], 200));
      case 'diff.notes.send': {
        const id = asString(args[0], 200);
        const c = this.channels.get(id);
        const composed = this.worktrees.compose(id, c.name);
        if (!composed) throw new Error('还没有待回传的批注');
        // 走任务消息：批注作为一条指令发给负责人，和老板自己打字一样（副本目录也一并带过去）
        this.runtime.arm();
        await this.channels.send(id, composed.text);
        this.worktrees.markSent(composed.ids);
        return { sent: composed.ids.length };
      }
      case 'learn.list':
        return this.learn.list(asOptionalString(args[0], 200), (asOptionalString(args[1], 20) as 'pending' | 'accepted' | 'ignored' | undefined));
      case 'learn.accept':
        return this.#acceptLearnCandidate(asString(args[0], 200));
      case 'learn.ignore':
        return this.learn.decide(asString(args[0], 200), 'ignored');
      case 'library.list':
        return this.library.list((args[0] ?? {}) as LibraryQuery);
      case 'library.archive':
        return { archived: this.library.archive(Array.isArray(args[0]) ? args[0].map(String) : []) };
      case 'library.unarchive':
        return { unarchived: this.library.unarchive(Array.isArray(args[0]) ? args[0].map(String) : []) };
      case 'workflows.list':
        return this.workflows.list();
      case 'workflows.get':
        return this.workflows.get(asString(args[0], 200));
      case 'workflows.create':
        return this.workflows.create((args[0] ?? {}) as Record<string, unknown>);
      case 'workflows.save':
        return this.workflows.save(asString(args[0], 200), (args[1] ?? {}) as Record<string, unknown>);
      case 'workflows.delete': {
        this.workflows.remove(asString(args[0], 200));
        return this.workflows.list();
      }
      case 'workflows.run': {
        const id = asString(args[0], 200);
        const inputs = args[1] && typeof args[1] === 'object' ? (args[1] as Record<string, unknown>) : undefined;
        return this.workflows.run(id, inputs, (e) => {
          if (e.type === 'run-end') {
            this.bus.emit({ type: 'workflow-run', workflowId: id, runId: e.runId, event: 'run-end', run: e.run });
            return;
          }
          this.bus.emit({
            type: 'workflow-run',
            workflowId: id,
            runId: e.runId,
            event: e.type,
            nodeId: e.nodeId,
            step: e.type === 'node-end' ? e.step : undefined,
          });
        });
      }
      case 'workflows.runs':
        return this.workflows.runs(asString(args[0], 200), typeof args[1] === 'number' ? args[1] : 20);
      case 'workflows.templates':
        return this.plugins.workflowTemplates();
      case 'workflows.instantiate': {
        const tpl = this.plugins.workflowTemplate(asString(args[0], 200), typeof args[1] === 'number' ? args[1] : 0);
        return this.workflows.create({ title: tpl.title, description: tpl.description, nodes: tpl.nodes, edges: tpl.edges });
      }
      case 'usage.overview':
        return this.usage.overview(typeof args[0] === 'number' ? args[0] : 14);
      case 'usage.balance':
        return this.usage.balances();
      case 'usage.quota.set': {
        const profileId = asString(args[0], 64);
        const tokens = Number(args[1] ?? 0);
        this.usage.setQuota(profileId, Number.isFinite(tokens) ? tokens : 0);
        return this.usage.balances();
      }
      case 'team.messages': {
        // 所有助手之间的沟通：只列 sender 是助手的消息（老板/系统/自动化的不算）
        // 第二个参数可选：只取这些助手之间的（任务页按成员过滤用）
        const limit = typeof args[0] === 'number' ? args[0] : 500;
        const only = Array.isArray(args[1]) ? (args[1] as unknown[]).filter((x): x is string => typeof x === 'string' && x.length > 0) : undefined;
        const names = new Map(this.agents.list().map((a) => [a.id, a.name]));
        return this.mailbox.listTeamMessages(limit, only).map((m) => ({
          id: m.id,
          at: m.at,
          fromId: m.senderAgentId ?? '',
          fromName: names.get(m.senderAgentId ?? '') ?? m.senderAgentId ?? '（已删除的助手）',
          toId: m.agentId,
          toName: names.get(m.agentId) ?? '（已删除的助手）',
          text: m.text,
          threadId: m.threadId,
        }));
      }
      default:
        throw new Error(`未知方法：${String(method)}`);
    }
  }

  /** 只读：供测试与自检 */  describe(): Record<string, unknown> {
    return {
      dataDir: this.paths.dataDir,
      dbFile: this.db.file,
      accessLabels: ACCESS_LABELS,
      automationRunning: this.automation.running,
      orchestratorError: this.orchestratorError,
      legacyRoot: fs.existsSync(path.resolve(this.paths.dataDir)) ? this.paths.dataDir : null,
    };
  }
}

export type { StudioEvent };
