// 回合引擎：每个 agent 一次只干一件事。出队 → 开回合 → 跑 provider → 结算（回合与投递同一事务）→ 再出队。
// 产物：agent 回答落库；带"期待回复"的消息，回答会自动送回发消息的队友（agent 互回）。
import type { Settings } from '../shared/types.js';
import { maybeCompact, readSummary } from './compaction.js';
import type { AgentConfig, ChatItem, Delivery, Message, PendingItem, PendingResponse, ProviderAdapter, ProviderEvent, ProviderHost, ProviderId, StudioEvent, TurnInput } from '../shared/types.js';
import type { Db } from './db.js';
import type { AgentStore } from './agents.js';
import type { MailboxStore } from './mailbox.js';
import { Attention, type Responder } from './attention.js';
import type { Bus } from './events.js';
import { newId, now } from '../shared/utils.js';
import { recordUsage } from './usage.js';

export interface RuntimeDeps {
  db: Db;
  agents: AgentStore;
  mailbox: MailboxStore;
  attention: Attention;
  bus: Bus;
  providers: Record<ProviderId, ProviderAdapter>;
  resolveAgent: (idOrName: string) => AgentConfig | undefined;
  historyLimit?: number;
  /** 压缩要用到内置接口的密钥；没配就走规则式要点 */
  settings?: () => Settings;
  /** agent 状态变化时通知（由 Studio 生成 AgentView 推给界面） */
  onAgentsChanged?: () => void;
  onThreadsChanged?: (agentId: string) => void;
  /** 派活状态跟着投递自动走：开跑置 doing、跑完置 review（由 Studio 注入 AssignmentStore） */
  assignmentHook?: {
    markDeliveryRunning: (deliveryId: string) => void;
    markDeliveryEnded: (deliveryId: string, status: 'completed' | 'failed' | 'interrupted' | 'cancelled', note?: string) => void;
  };
  /** 这一轮该在哪个目录跑（任务隔离副本 / 会话沙箱）：返回空就用助手自己的 workspacePath */
  cwdForDelivery?: (deliveryId: string, agentId: string) => string | undefined | Promise<string | undefined>;
  /** 任务里派生出来的投递（派活/开线程）继承发起方的目录，整个任务在同一个隔离副本里干 */
  inheritCwd?: (deliveryId: string, cwd: string) => void;
}

interface Active {
  turnId: string;
  deliveryId: string;
  controller: AbortController;
  threadId: string;
  /** 被谁打断的（写进结算文案，老板能分清"我按的"和"插队打断的"） */
  reason?: string;
  /** 这一轮在哪个目录跑（任务隔离副本）；派活时传给被派的人 */
  cwd?: string;
}

/** 每轮塞给模型的原始历史总预算（字数，可在设置里改）：超了就从最早的开始丢 */
const HISTORY_BUDGET_CHARS = 32_000;

function clipHistoryText(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.75);
  const tail = max - head;
  return `${text.slice(0, head)}\n\n…（中间省略 ${text.length - max} 字，需要原文就让我读文件或看线程记录）…\n\n${text.slice(-tail)}`;
}

/** 交接单正文上限：队友互回只带这么多，全文留在发送方的对话里，需要细节时用 read_teammate_message 查 */
const HANDOFF_BODY_CHARS = 1_500;

/** 队友之间的回复统一走"交接单"：结论一行 + 正文节选 + 全文在哪能查。
 *  以前是把整段回答原样灌给对方，团队来回几轮 token 全花在搬运长文上。 */
function handoffText(fromName: string, answer: string): string {
  const flat = answer.trim();
  const conclusion = (flat.split(/\n+/)[0] ?? '').slice(0, 200);
  const clipped = flat.length > HANDOFF_BODY_CHARS;
  const body = clipped ? `${flat.slice(0, HANDOFF_BODY_CHARS)}\n…（这段还有 ${flat.length - HANDOFF_BODY_CHARS} 字没带过来）` : flat;
  const hint = clipped
    ? `\n\n（完整回答在「${fromName}」的对话里：用 read_teammate_message 查 agent="${fromName}"，或直接读产物文件）`
    : '';
  return `[队友 ${fromName} 回话]\n结论：${conclusion}\n\n${body}${hint}`;
}

/** 自动续跑护栏：连续自动续跑最多几段（每段 = 一回合的步数上限），到了真停防失控烧钱 */
const AUTO_CONT_MAX_SEG = 5;

export class Runtime {
  readonly providers: Record<ProviderId, ProviderAdapter>;
  private readonly active = new Map<string, Active>();
  /** 自动续跑的连续段计数（按助手记）：老板发真消息或重启时清零 */
  private readonly autoContSeg = new Map<string, number>();
  /** 老板是否已经发过话；没 arm 之前一律不开跑（重启后等你指令） */
  private armed = false;
  /** 临时的对话项（工具调用、系统提示）。消息本体在库里，重启不丢；工具项重启后不保留。 */
  private readonly chatItems = new Map<string, ChatItem[]>();
  private readonly turnThreads = new Map<string, string>();
  private readonly historyLimit: number;

  constructor(private readonly deps: RuntimeDeps) {
    this.historyLimit = deps.historyLimit ?? 80;
    this.providers = deps.providers;
  }

  isRunning(agentId: string): boolean {
    return this.active.has(agentId);
  }

  /** 这个助手当前这一轮在哪个目录干活（任务隔离副本）；派活时让被派的人也进同一个副本 */
  activeCwd(agentId: string): string | undefined {
    return this.active.get(agentId)?.cwd;
  }

  liveDeliveryIds(): Set<string> {
    return new Set([...this.active.values()].map((a) => a.deliveryId));
  }

  /** 启动：把上次没结算的投递和回合标为 interrupted；不自动开跑，等老板发话（arm） */
  start(): { deliveries: number; turns: number } {
    return this.deps.mailbox.recoverInterrupted(this.liveDeliveryIds());
  }

  /**
   * 老板发话后才允许开跑。启动时不 arm，所以重新打开应用不会自己动，
   * 也不会把上次没跑完的队列自动续上。
   */
  arm(): number {
    if (this.armed) return 0;
    this.armed = true;
    let n = 0;
    for (const a of this.deps.agents.list()) {
      this.kick(a.id);
      n++;
    }
    return n;
  }

  isArmed(): boolean {
    return this.armed;
  }

  /** 关窗口/退出时：把在跑的这一轮标成中断，并通知各家 CLI 停手 */
  async shutdown(): Promise<void> {
    for (const [agentId, a] of this.active) {
      try {
        this.deps.mailbox.setStatus(a.deliveryId, 'interrupted', { error: '老板关闭了窗口，这一轮已中断（进度和已完成的消息都已保存）' });
      } catch {
        // 状态写不进去也不能阻止退出
      }
      a.controller.abort();
      try {
        this.deps.providers[this.deps.agents.require(agentId).provider]?.interrupt?.(a.threadId);
      } catch {
        // 忽略
      }
    }
  }

  kick(agentId: string) {
    if (!this.armed) return;
    if (this.active.has(agentId)) return;
    const agent = this.deps.agents.get(agentId);
    if (!agent) return;
    if (this.deps.mailbox.isPaused(agentId)) return;
    const next = this.deps.mailbox.nextQueued(agentId);
    if (!next) return;
    // #run 内部已尽量吞异常；这里再兜一层：程序正在退出（库已关）时不能变成 unhandledRejection
    void this.#run(agent, next).catch((e) => {
      try {
        this.deps.mailbox.setStatus(next.id, 'failed', { error: (e as Error).message });
      } catch {
        // 库都关了，没什么能做的
      }
    });
  }

  interrupt(agentId: string, reason = '老板中断') {
    const a = this.active.get(agentId);
    if (!a) return false;
    a.reason = reason;
    a.controller.abort();
    this.deps.providers[this.deps.agents.require(agentId).provider]?.interrupt?.(a.threadId);
    this.deps.attention.cancelAgent(agentId, `被${reason}`);
    return true;
  }

  /** 单停：中断在跑回合 + 取消排队消息，未执行的原样列在聊天里（不丢，想跑哪条老板重发） */
  stopOne(agentId: string, reason: string): { interrupted: boolean; cancelled: number } {
    // 先取走队列再中断：中断结算完会 kick()，队列已空就不会把排队的消息又拉起来跑
    const queued = this.deps.mailbox.takeQueuedSnapshot(agentId);
    if (queued.length) {
      const noteId = newId('msg');
      const list = queued.map((q, i) => `${i + 1}. ${q.text.slice(0, 160)}`).join('\n');
      const text = `⏹ ${reason}。有 ${queued.length} 条排队的消息没有执行，原文如下（想跑哪条请重新发送）：\n${list}`;
      this.deps.mailbox.recordMessage({ id: noteId, agentId, author: 'automation', text });
      this.pushChat(agentId, { id: noteId, kind: 'message', author: 'automation', text, at: now() });
    }
    const interrupted = this.interrupt(agentId, reason);
    this.#emitAgents();
    return { interrupted, cancelled: queued.length };
  }

  /** 停摆清单里「谁发的」称呼 */
  #senderLabel(senderKind: string, senderAgentId?: string): string {
    if (senderKind === 'user') return '老板';
    if (senderKind === 'automation') return '自动化任务';
    if (senderKind === 'agent') return `队友 ${this.deps.agents.get(senderAgentId ?? '')?.name ?? senderAgentId ?? '?'}`;
    return senderKind;
  }

  /**
   * 全停：所有人中断 + 队列清空，未完成的打包成「停摆清单」落库给主助手。
   * 清单用 recordMessage（不进队列）——主助手下一轮能从历史看到它，但不会立刻触发复工；
   * 清单末尾写明「等老板的新指示」，防止它自作主张把活全派回去（全停就白按了）。
   */
  stopAll(mainAgentId: string): { interrupted: number; cancelled: number } {
    const main = this.deps.agents.get(mainAgentId);
    if (!main) throw new Error(`找不到主助手：${mainAgentId}`);
    const mainThreadId = this.deps.agents.listThreads(mainAgentId)[0]?.id;
    const lines: string[] = [];
    let interruptedN = 0;
    let cancelledN = 0;
    for (const ag of this.deps.agents.list()) {
      const queued = this.deps.mailbox.takeQueuedSnapshot(ag.id);
      cancelledN += queued.length;
      const running = this.isRunning(ag.id);
      if (running) {
        this.interrupt(ag.id, '老板执行了「全部停止」');
        interruptedN += 1;
      }
      if (!queued.length && !running) continue;
      const label = ag.id === mainAgentId ? `${ag.name}（你）` : ag.name;
      const state = running ? '正在跑的回合已中断（半截回答已保存）' : '空闲';
      const list = queued.length
        ? queued.map((q, i) => `  ${i + 1}. [${this.#senderLabel(q.senderKind, q.senderAgentId)}] ${q.text.slice(0, 160)}`).join('\n')
        : '  （没有排队消息）';
      lines.push(`- [${label}] ${state}；未执行队列 ${queued.length} 条：\n${list}`);
    }
    const text = [
      '⏹ 老板执行了「全部停止」，所有助手已停下。停摆清单：',
      ...lines,
      '',
      '注意：先不要自行复工，也不要重新派活——等老板的新指示。收到新指示后，按上面的断点和未执行队列重新调整再下发，新指令要写明「此条取代之前那条」。',
    ].join('\n');
    const noteId = newId('msg');
    this.deps.mailbox.recordMessage({ id: noteId, agentId: mainAgentId, threadId: mainThreadId, author: 'automation', text });
    this.pushChat(mainAgentId, { id: noteId, kind: 'message', author: 'automation', text, at: now() });
    this.#emitAgents();
    return { interrupted: interruptedN, cancelled: cancelledN };
  }

  // 老板（界面）或本地脚本回答挂起事项
  respond(requestId: string, response: PendingResponse, responder: Responder): void {
    this.deps.attention.respond(requestId, response, responder);
  }

  listPending(agentId?: string): PendingItem[] {
    return this.deps.attention.list(agentId);
  }

  listChatItems(agentId: string, threadId?: string): ChatItem[] {
    const all = [...(this.chatItems.get(agentId) ?? [])];
    if (!threadId) return all;
    return all.filter((it) => !it.turnId || this.turnThreads.get(it.turnId) === threadId);
  }

  pushChat(agentId: string, item: Omit<ChatItem, 'id' | 'at'> & { id?: string; at?: string }): ChatItem {
    const full: ChatItem = { ...item, id: item.id ?? newId('ci'), at: item.at ?? now(), updatedAt: now() } as ChatItem;
    const list = this.chatItems.get(agentId) ?? [];
    list.push(full);
    if (list.length > 500) list.splice(0, list.length - 500);
    this.chatItems.set(agentId, list);
    this.deps.bus.emit({ type: 'chat-item', agentId, item: full });
    return full;
  }

  updateChat(agentId: string, item: ChatItem) {
    const list = this.chatItems.get(agentId);
    if (!list) return;
    const i = list.findIndex((x) => x.id === item.id);
    // 每次修改都盖上新时间戳：渲染端合并快照时靠它判断谁新谁旧
    if (i >= 0) list[i] = { ...list[i], ...item, updatedAt: now() };
    this.deps.bus.emit({ type: 'chat-item-updated', agentId, item: i >= 0 ? list[i] : { ...item, updatedAt: now() } });
  }

  async #run(agent: AgentConfig, delivery: Delivery) {
    const message = this.deps.mailbox.getMessage(delivery.messageId);
    if (!message) {
      this.deps.mailbox.setStatus(delivery.id, 'failed', { error: '找不到对应消息' });
      return;
    }
    const turnId = newId('turn');
    const controller = new AbortController();
    // 老板/定时任务发的真消息会把自动续跑计数清零（新一轮任务重新算护栏）；续跑消息本身不清
    if (!message.clientMessageId?.startsWith('autocont:')) this.autoContSeg.delete(agent.id);
    // 先占住 active 再去解析工作目录：解析要走 git（会话沙箱），期间若被再次 kick，
    // active 里没有这一轮就会被当成"空闲"重复起一轮（同一投递跑两次、模型请求翻倍）。
    this.active.set(agent.id, { turnId, deliveryId: delivery.id, controller, threadId: message.threadId ?? '', cwd: undefined });
    // 隔离：任务用任务副本；没进任务时用该助手自己的会话沙箱（没接隔离就是空，按助手自己的目录）
    let turnCwd: string | undefined;
    try {
      turnCwd = await this.deps.cwdForDelivery?.(delivery.id, agent.id);
    } catch {
      // 隔离目录拿不到就按助手自己的目录跑，别把这一轮弄挂
      turnCwd = undefined;
    }
    const threadId = message.threadId || this.deps.agents.ensureThread(agent.id);
    message.threadId = threadId;
    this.deps.mailbox.setMessageThread(message.id, threadId);

    this.turnThreads.set(turnId, threadId);
    this.active.set(agent.id, { turnId, deliveryId: delivery.id, controller, threadId, cwd: turnCwd });
    this.deps.mailbox.setStatus(delivery.id, 'starting', { turnId });
    this.deps.db.transact(() => {
      this.deps.db.dispatch('turn', turnId, 'turn-started', { agentId: agent.id, threadId, deliveryId: delivery.id });
      this.deps.db.run(
        `INSERT INTO turns (id, thread_id, agent_id, delivery_id, status, started_at) VALUES (?, ?, ?, ?, 'running', ?)`,
        turnId, threadId, agent.id, delivery.id, now(),
      );
    });
    this.deps.mailbox.setStatus(delivery.id, 'running');
    this.deps.assignmentHook?.markDeliveryRunning(delivery.id);
    this.#emitAgents();

    // 这一轮的用量与计费归属（内置接口才归到某条 profile 上）
    const turnUsage = { inputTokens: 0, outputTokens: 0 };
    const usageModel = agent.model || (agent.provider === 'direct' ? (this.deps.settings?.().directModel ?? '') : '');
    const usageProfile = agent.provider === 'direct' ? (agent.profileId || this.deps.settings?.().activeDirectProfile || '') : '';

    const onEvent = (e: ProviderEvent) => {
      // 适配器每回报一次就是一次增量（不同驱动可能多轮/多次），这里累加成这一轮的总量
      if (e.type === 'usage') {
        turnUsage.inputTokens += Number(e.inputTokens ?? 0);
        turnUsage.outputTokens += Number(e.outputTokens ?? 0);
      }
      this.#onProviderEvent(agent, turnId, e);
    };

    const host: ProviderHost = {
      deliveryId: delivery.id,
      requestApproval: async (req, onChoice) => {
        const item = this.pushChat(agent.id, { kind: 'approval', turnId, author: 'system', text: req.reason, pending: { type: 'approval', requestId: '', agentId: agent.id, turnId, kind: req.kind, command: req.command, cwd: req.cwd, path: req.path, reason: req.reason, ownerOnly: req.ownerOnly, setup: req.setup, at: now() } });
        const d = await this.deps.attention.requestApproval(req, onChoice);
        this.updateChat(agent.id, { ...item, pending: undefined, text: `${req.reason}\n→ ${d === 'accept' ? '老板：允许' : '老板：拒绝'}` });
        return d;
      },
      requestInput: async (req) => {
        const item = this.pushChat(agent.id, { kind: 'prompt', turnId, author: 'system', text: req.questions.map((q) => q.question).join(' / '), pending: { type: 'prompt', requestId: '', agentId: agent.id, turnId, questions: req.questions, ownerOnly: req.ownerOnly, at: now() } });
        const ans = await this.deps.attention.requestInput(agent.id, turnId, req.questions, req.ownerOnly);
        this.updateChat(agent.id, { ...item, pending: undefined, text: `${req.questions.map((q) => q.question).join(' / ')}\n→ ${ans ? JSON.stringify(ans) : '老板跳过'}` });
        return ans;
      },
      sendMessage: async (to, text, expectsReply, opts) => {
        const target = this.deps.resolveAgent(to) ?? this.deps.resolveAgent(to.trim());
        if (!target) throw new Error(`找不到队友「${to}」。可用的队友：${this.deps.agents.list().map((a) => a.name).join('、')}`);
        if (target.id === agent.id) throw new Error('不能给自己发消息');
        const r = this.deps.mailbox.enqueue({ sender: { kind: 'agent', agentId: agent.id }, recipientAgentIds: [target.id], text, expectsReply, priority: opts?.priority, clientMessageId: `${delivery.id}:${Math.random().toString(36).slice(2, 8)}` });
        if (turnCwd) for (const d of r.deliveries) this.deps.inheritCwd?.(d.id, turnCwd);
        this.kick(target.id);
      },
      interruptAgent: (id) => this.interrupt(this.deps.resolveAgent(id)?.id ?? id, `队友 ${agent.name} 打断`),
      spawnThread: async (title, firstMessage) => {
        const t = this.deps.agents.createThread(agent.id, title.slice(0, 60) || '子任务', turnId);
        const r = this.deps.mailbox.enqueue({ sender: { kind: 'agent', agentId: agent.id }, recipientAgentIds: [agent.id], text: firstMessage, threadId: t.id, clientMessageId: `spawn:${t.id}` });
        if (turnCwd) for (const d of r.deliveries) this.deps.inheritCwd?.(d.id, turnCwd);
        this.pushChat(agent.id, { kind: 'tool', turnId, toolName: 'spawn_thread', toolSummary: `→ 新线程「${t.title}」`, toolOk: true });
        this.deps.onThreadsChanged?.(agent.id);
        return { threadId: t.id };
      },
    };

    const provider = this.deps.providers[agent.provider];
    let status: 'completed' | 'failed' | 'interrupted' = 'completed';
    let answer = '';
    let error: string | undefined;
    let sessionId: string | undefined;
    // 步数是否被跑满（模型自己收工时为 false）：跑满说明活可能没干完，要给老板一个"下一步"提示
    let stepsExhausted = false;
    let roundsUsed = 0;
    /** 被打断的原因（老板按停 / 插队 / 队友打断） */
    let interruptWhy = '';
    try {
      if (!provider) throw new Error(`没有 ${agent.provider} 的适配器`);
      const resume = this.deps.agents.activeSession(threadId, agent.provider);
      // 上下文压缩：超过阈值就把更早的对话压成要点（保留最近 N 条原文）。
      // 老板插队那轮跳过：插队就是要它立刻按新话说，压缩既拖时间，又把刚说的话挤进摘要里。
      if (this.deps.settings && !message.front) {
        try {
          const done = await maybeCompact({ db: this.deps.db, threadId, agentName: agent.name, settings: this.deps.settings(), agentTriggerChars: agent.compactTriggerChars });
          if (done) {
            // 压缩也是真花钱：单独记一条（不算进这一轮的对话用量）
            if (done.usage) {
              recordUsage(this.deps.db, {
                id: `compact:${turnId}`,
                agentId: agent.id,
                agentName: agent.name,
                provider: agent.provider,
                model: usageModel,
                profileId: usageProfile,
                threadId,
                source: 'compaction',
                ...done.usage,
              });
            }
            this.pushChat(agent.id, {
              kind: 'system',
              text: `上下文已压缩：更早的 ${done.dropped} 条合并成要点（${done.usedModel ? '模型总结' : '规则要点'}），保留最近 ${done.kept} 条原文。`,
            });
          }
        } catch {
          // 压缩失败不影响这一轮，继续用原文
        }
      }
      const summary = readSummary(this.deps.db, threadId);
      // 助手自己设了预算就用它的（agents.update 已归一化为数字），否则跟全局设置
      const agentBudget = agent.contextBudgetChars;
      const budget = (typeof agentBudget === 'number' && agentBudget >= 4_000)
        ? agentBudget
        : (this.deps.settings?.().contextBudgetChars ?? HISTORY_BUDGET_CHARS);
      const itemCap = Math.max(2_000, Math.round(budget / 8));
      const rawHistory: Array<{ role: 'user' | 'assistant'; text: string; attachments?: Message['attachments'] }> = this.deps.mailbox.listMessages(agent.id, this.historyLimit * 2, threadId)
        .filter((m) => (m.author === 'user' || m.author === 'agent' || m.author === 'automation') && m.id !== message.id)
        .slice(-this.historyLimit)
        .map((m) => {
          // 谁的留言要标出来：队友发来的算"用户侧"（不是自己说的），老板的标老板，自动化的标自动化
          const fromOther = m.author === 'agent' && m.senderAgentId && m.senderAgentId !== agent.id;
          const name = fromOther ? (this.deps.resolveAgent(m.senderAgentId!)?.name ?? '队友') : '';
          const role = m.author === 'agent' && !fromOther ? ('assistant' as const) : ('user' as const);
          const tag = fromOther ? `[队友 ${name} 发来] ` : m.author === 'user' ? '[老板] ' : m.author === 'automation' ? '[自动化任务] ' : '';
          return { role, text: `${tag}${m.text}`, attachments: m.attachments };
        });
      // 按字数预算装历史：从最近往前装，装不下就停。最近几轮原样保留，早的不硬塞（省 token，也不让早年的长回答挤掉当下的活）
      // 注意用老板设置的 budget，不是 HISTORY_BUDGET_CHARS 常量——v0.3.13 之前这里用错了常量，设置调大不生效
      const history: typeof rawHistory = [];
      let usedChars = 0;
      for (let i = rawHistory.length - 1; i >= 0; i--) {
        const item = rawHistory[i]!;
        const text = clipHistoryText(item.text, itemCap);
        if (history.length > 0 && usedChars + text.length > budget) break;
        usedChars += text.length;
        history.unshift({ ...item, text });
      }
      if (summary) history.unshift({ role: 'user' as const, text: `【更早的对话要点，已压缩 ${summary.dropped} 条】\n${summary.summary}` });
      // 这条新消息本身也标来源：队友转来的、自动化触发的、老板说的，三种优先级不一样
      const fromMate = message.author === 'agent' && Boolean(message.senderAgentId) && message.senderAgentId !== agent.id;
      const mateName = fromMate ? (this.deps.resolveAgent(message.senderAgentId!)?.name ?? '队友') : '';
      const currentText = fromMate
        ? `[队友 ${mateName} 发来] ${message.text}`
        : message.author === 'automation'
          ? `[自动化任务] ${message.text}`
          : `[老板] ${message.text}`;
      // 隔离副本只传给内置模型：CLI 助手的工作目录决定 --resume 的会话归属，中途换目录会让会话找不到，
      // 所以 CLI 那边靠提示词里的绝对路径干活（任务提示词里已经写明副本路径）。
      const out = await provider.runTurn({ turnId, threadId, agent, text: currentText, history, resumeSessionId: resume?.externalSessionId, signal: controller.signal, attachments: message.attachments, cwd: agent.provider === 'direct' ? turnCwd : undefined, maxToolRounds: agent.maxToolRounds }, host, onEvent);
      answer = out.answer;
      sessionId = out.sessionId;
      if (out.interrupted) status = 'interrupted';
      stepsExhausted = Boolean(out.stepsExhausted);
      roundsUsed = out.roundsUsed ?? 0;
    } catch (e) {
      const aborted = controller.signal.aborted;
      // 被打断时说清是谁打断的：老板亲手按停 / 老板插队 / 队友打断，三种文案不一样
      interruptWhy = aborted ? (this.active.get(agent.id)?.reason ?? '') : '';
      status = aborted ? 'interrupted' : 'failed';
      error = aborted ? (interruptWhy ? `这一轮被${interruptWhy}` : '这一轮被中断') : (e as Error).message;
      answer = aborted ? `（${interruptWhy ? `这一轮被${interruptWhy}` : '这一轮被中断'}）` : '';
    } finally {
      this.active.delete(agent.id);
      this.deps.attention.cancelAgent(agent.id, status === 'interrupted' ? '回合被中断' : '回合结束');
    }

    if (sessionId) this.deps.agents.bindSession(threadId, agent.provider, sessionId, agent.model);

    // 收尾：这一轮所有思考块收起、正文段封口（正常结束/被中断都要）
    this.#sealSegments(agent.id, turnId);

    // 这一轮流出来的正文段（按顺序）：被中断时整份落库，正常完成时最后一段当正式回答显示
    const segs = (this.chatItems.get(agent.id) ?? []).filter((x) => x.id.startsWith(`ci-text-${turnId}`) && x.text?.trim());
    const partialText = segs.map((x) => x.text!.trim()).join('\n\n');

    // 结算：回合终态 + 投递终态 + agent 回答，同一事务
    const answerMessageId = newId('msg');
    const stepsNoteId = newId('msg');
    const partialNoteId = newId('msg');
    let stepsNoteText: string | null = null;
    let partialNoteText: string | null = null;
    this.deps.db.transact(() => {
      this.deps.db.run(`UPDATE turns SET status = ?, ended_at = ?, answer = ?, error = ? WHERE id = ?`, status, now(), answer || null, error ?? null, turnId);
      this.deps.db.dispatch('turn', turnId, 'turn-ended', { agentId: agent.id, status, error });
      this.deps.mailbox.setStatus(delivery.id, status, { error, answer: answer || undefined });
      // 派活跟着走：跑完 → 待验收；失败/被打断 → 回到待做（活还欠着）
      this.deps.assignmentHook?.markDeliveryEnded(delivery.id, status, status === 'completed' ? undefined : error);
      if (status === 'completed' && answer) {
        this.deps.mailbox.recordMessage({ id: answerMessageId, agentId: agent.id, threadId, author: 'agent', text: answer, replyToMessageId: message.id });
      }
      // 步数跑满不算失败，但活可能没干完：落一条系统消息，老板能看清"这轮是被掐停的"，知道该回复「继续」
      if (status === 'completed' && stepsExhausted) {
        stepsNoteText = `⏹ 这一轮跑满了工具步数上限（${roundsUsed} 轮）就停了，不是模型自己收工。上面说的活可能没干完。回复「继续」让它接着干，或直接下新指令。`;
        this.deps.mailbox.recordMessage({ id: stepsNoteId, agentId: agent.id, threadId, author: 'system', text: stepsNoteText });
      }
      if (status === 'interrupted' && partialText && partialText !== '（这一轮被中断）') {
        partialNoteText = `${partialText}\n\n（这条回答被中断，后续按老板的新指令继续）`;
        this.deps.mailbox.recordMessage({ id: partialNoteId, agentId: agent.id, threadId, author: 'agent', text: partialNoteText, replyToMessageId: message.id });
      }
      if (error && status === 'failed') this.deps.mailbox.recordMessage({ agentId: agent.id, threadId, author: 'system', text: `错误：${error}` });
      // 用量落库（被中断/失败也要记：token 已经花出去了）
      recordUsage(this.deps.db, {
        id: `turn:${turnId}`,
        agentId: agent.id,
        agentName: agent.name,
        provider: agent.provider,
        model: usageModel,
        profileId: usageProfile,
        threadId,
        source: 'turn',
        ...turnUsage,
      });
    });
    // 落库消息实时补推：recordMessage 只写库、不发事件，界面在结算瞬间收不到——
    // 流式气泡被清空后回答当场消失，要切一次助手/再发一条消息才回来（0.3.18 真机截图实锤）。
    // 用同一 id 推，之后快照按 id 去重，不会显示两份。
    if (status === 'completed' && answer) {
      // 显示用的正式回答只取最后一段正文：前面的段落已经交织在时间线里，整份灌进去会重复
      const lastSegText = segs.length ? segs[segs.length - 1]!.text!.trim() : answer;
      this.pushChat(agent.id, { id: answerMessageId, turnId, kind: 'message', author: 'agent', text: lastSegText, at: now() });
    }
    if (stepsNoteText) this.pushChat(agent.id, { id: stepsNoteId, turnId, kind: 'message', author: 'system', text: stepsNoteText, at: now() });
    if (partialNoteText) this.pushChat(agent.id, { id: partialNoteId, turnId, kind: 'message', author: 'agent', text: partialNoteText, at: now() });

    // 流式正文气泡收尾：正式回答已经实时推给界面，清掉"最后一段"避免显示两遍；
    // 更早的段落保留在时间线里（Trae 式交织，重启后随内存清空，正式回答在库里不丢）。
    // 被中断时全清：半截回答已经落库成消息。失败的回合不落回答，保留流式现场。
    if (status !== 'failed') {
      const segList = (this.chatItems.get(agent.id) ?? []).filter((x) => x.id.startsWith(`ci-text-${turnId}`) && x.text?.trim());
      const clearIds = status === 'interrupted' ? segList.map((x) => x.id) : segList.length ? [segList[segList.length - 1]!.id] : [];
      for (const id of clearIds) {
        const textItem = (this.chatItems.get(agent.id) ?? []).find((x) => x.id === id);
        if (textItem) this.updateChat(agent.id, { ...textItem, text: '' });
      }
    }

    if (status === 'failed') {
      this.pushChat(agent.id, { kind: 'error', turnId, author: 'system', text: error ?? '回合失败' });
    } else if (status === 'interrupted') {
      this.pushChat(agent.id, { kind: 'system', turnId, author: 'system', text: `这一轮被${interruptWhy || '中断'}（上下文已保留）` });
    }

    // 自动续跑：开关开着且活被步数阀掐停时，自动发「继续」接着干，不用老板手动推。
    // 护栏：连续自动续跑最多 AUTO_CONT_MAX_SEG 段，到了就真停（防失控烧钱）。
    // 段数只记在内存里：老板发的真消息会把计数清零（新一轮任务重新算），重启也清零。
    if (status === 'completed' && stepsExhausted && agent.autoContinue) {
      const seg = (this.autoContSeg.get(agent.id) ?? 0) + 1;
      if (seg > AUTO_CONT_MAX_SEG) {
        this.pushChat(agent.id, { kind: 'system', turnId, author: 'system', text: `⏹ 自动续跑护栏（连续 ${AUTO_CONT_MAX_SEG} 段）已用完，先停下。要接着干请回复「继续」，或把「每段步数上限」调大。` });
      } else {
        this.autoContSeg.set(agent.id, seg);
        this.deps.mailbox.enqueue({
          sender: { kind: 'automation' },
          recipientAgentIds: [agent.id],
          threadId,
          text: `继续（自动续跑第 ${seg} 段：上一段跑满 ${agent.maxToolRounds ?? this.deps.settings?.().maxToolRounds ?? 24} 轮步数上限被掐停，接着干没干完的活，别重复已经做过的）`,
          clientMessageId: `autocont:${turnId}`,
        });
        this.kick(agent.id);
      }
    }

    // agent 互回：只在对方明确"期待回复"时，把回答送回去；回复消息本身不再期待回复（防止无限乒乓）。
    if (status === 'completed' && answer && message.senderAgentId && message.expectsReply) {
      const sender = this.deps.agents.get(message.senderAgentId);
      if (sender) {
        this.deps.mailbox.enqueue({ sender: { kind: 'agent', agentId: agent.id }, recipientAgentIds: [sender.id], text: handoffText(agent.name, answer), replyToMessageId: message.id, clientMessageId: `reply:${answerMessageId}`, threadId: sender.id === agent.id ? threadId : undefined });
        this.kick(sender.id);
      }
    }

    this.#emitAgents();
    this.kick(agent.id);
  }

  #onProviderEvent(agent: AgentConfig, turnId: string, e: import('../shared/types.js').ProviderEvent) {
    switch (e.type) {
      case 'tool-started': {
        // 工具登场 = 前面的正文段和思考都封口：再流出来的开新段（Trae 式按时间交织）
        this.#sealSegments(agent.id, turnId);
        this.pushChat(agent.id, { kind: 'tool', turnId, toolName: e.name, toolSummary: e.summary, toolOk: undefined, todos: e.todos, id: `ci-${e.toolCallId}` });
        break;
      }
      case 'tool-completed':
        this.updateChat(agent.id, { id: `ci-${e.toolCallId}`, kind: 'tool', turnId, at: now(), toolSummary: e.summary, toolOk: e.ok, todos: e.todos });
        break;
      case 'session':
        this.deps.agents.bindSession(this.deps.agents.ensureThread(agent.id), agent.provider, e.sessionId, agent.model);
        break;
      case 'text-delta': {
        // 开始输出正文 = 思考结束：把这一轮所有没收尾的思考块收起来
        for (const x of this.chatItems.get(agent.id) ?? []) {
          if (x.kind === 'thinking' && x.turnId === turnId && !x.thinkingDone) this.updateChat(agent.id, { ...x, thinkingDone: true });
        }
        // 没被封口就接着追加；封过口（中间插了工具）就开新段
        const prev = this.#lastItem(agent.id, (x) => x.id.startsWith(`ci-text-${turnId}`));
        if (prev && !prev.sealed) this.updateChat(agent.id, { ...prev, text: (prev.text ?? '') + e.delta });
        else {
          const n = (this.chatItems.get(agent.id) ?? []).filter((x) => x.id.startsWith(`ci-text-${turnId}`)).length;
          this.pushChat(agent.id, { id: n === 0 ? `ci-text-${turnId}` : `ci-text-${turnId}-s${n}`, kind: 'message', turnId, author: 'agent', text: e.delta });
        }
        break;
      }
      case 'reasoning-delta': {
        // 上一个思考块已经收尾（中间出过正文/工具）= 新的一轮思考，开新块
        const prev = this.#lastItem(agent.id, (x) => x.kind === 'thinking' && x.turnId === turnId);
        if (prev && !prev.thinkingDone) this.updateChat(agent.id, { ...prev, text: (prev.text ?? '') + e.delta, thinkingDone: false });
        else {
          const n = (this.chatItems.get(agent.id) ?? []).filter((x) => x.kind === 'thinking' && x.turnId === turnId).length;
          this.pushChat(agent.id, { id: n === 0 ? `ci-reason-${turnId}` : `ci-reason-${turnId}-s${n}`, kind: 'thinking', turnId, author: 'agent', text: e.delta, thinkingDone: false });
        }
        break;
      }
      default:
        break;
    }
  }

  /** 从后往前找一条聊天项（分段/封口判断都要找"最近的"） */
  #lastItem(agentId: string, pred: (x: ChatItem) => boolean): ChatItem | undefined {
    const list = this.chatItems.get(agentId) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      if (pred(list[i]!)) return list[i];
    }
    return undefined;
  }

  /** 把这一轮还没封口的正文段与思考块全部封口 */
  #sealSegments(agentId: string, turnId: string) {
    for (const x of this.chatItems.get(agentId) ?? []) {
      if (x.turnId !== turnId) continue;
      if (x.kind === 'thinking' && !x.thinkingDone) this.updateChat(agentId, { ...x, thinkingDone: true });
      if (x.id.startsWith(`ci-text-${turnId}`) && !x.sealed) this.updateChat(agentId, { ...x, sealed: true });
    }
  }

  #emitAgents() {
    this.deps.onAgentsChanged?.();
  }
}

export type { Message };
