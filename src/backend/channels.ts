// 任务（频道）：多个助手放进一个任务，绑定本地文件夹，指定负责人。
//   - 任务消息、成员、负责人、文件夹、指令、浏览器权限、频道记忆开关都存在库里
//   - 老板在任务里说话 → 派给负责人（或 @ 的成员）→ 它回话 → 回复写回任务
//   - 任务绑定的文件夹会真正加进成员的允许目录（不是只在提示词里写一句）
import fs from 'node:fs';
import path from 'node:path';
import type { AgentConfig, Channel, ChannelBrowser, ChannelMessage } from '../shared/types.js';
import { asOptionalString, asString } from '../shared/utils.js';
import type { Db } from './db.js';
import type { AgentStore } from './agents.js';
import type { MailboxStore } from './mailbox.js';
import type { Bus } from './events.js';

interface ChannelRow {
  id: string;
  name: string;
  title: string | null;
  description: string | null;
  instructions: string | null;
  lead_agent_id: string | null;
  folders: string;
  browser: string;
  keep_memory: number;
  summary: string | null;
  archived: number;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  channel_id: string;
  seq: number;
  author_kind: string;
  author_id: string | null;
  author_name: string | null;
  text: string;
  at: string;
}

export interface ChannelDeps {
  db: Db;
  agents: AgentStore;
  mailbox: MailboxStore;
  bus: Bus;
  kick: (agentId: string) => void;
  log: (s: string) => void;
  /** 任务隔离副本（git worktree）：派活前确保建好，工作目录指过去 */
  worktrees?: {
    ensure: (taskId: string) => Promise<{
      items: Array<{ path: string; branch: string; repo: string }>;
      skipped: Array<{ folder: string; reason: string }>;
      error?: string;
    }>;
  };
}

/** 这一轮该在哪干活：正常 = 副本；failed = 试过但没建成（如实告诉助手） */
type Isolation = { path: string; branch: string; repo: string } | { failed: string } | undefined;

const MAX_SEEN = 20;
const MAX_CHANNEL_MESSAGE = 20_000;

export class Channels {
  /** deliveryId → 这次派发属于哪个任务 */
  private readonly dispatches = new Map<string, { channelId: string; agentId: string; mode: 'reply' | 'compress' }>();
  /** deliveryId → 这一轮该在哪个目录跑（任务隔离副本）；任务里派生的投递沿用发起方的目录 */
  private readonly cwdByDelivery = new Map<string, string>();

  constructor(private readonly deps: ChannelDeps) {}

  /** 这条投递该在哪个目录跑（隔离副本）；没有就返回空，按助手自己的目录 */
  cwdForDelivery(deliveryId: string): string | undefined {
    return this.cwdByDelivery.get(deliveryId);
  }

  /** 任务里派生活动（派活、开线程）继承同一个副本目录，整个任务在同一个隔离区里干 */
  inheritCwd(deliveryId: string, cwd: string): void {
    this.cwdByDelivery.set(deliveryId, cwd);
    if (this.cwdByDelivery.size > 4_000) {
      // 只留最近的，长跑进程别把内存撑大（Map 按插入顺序，删最老的）
      const drop = this.cwdByDelivery.size - 3_000;
      let i = 0;
      for (const k of this.cwdByDelivery.keys()) {
        if (i++ >= drop) break;
        this.cwdByDelivery.delete(k);
      }
    }
  }

  list(): Channel[] {
    return this.deps.db
      .all<ChannelRow>('SELECT * FROM channels WHERE archived = 0 ORDER BY updated_at DESC')
      .map((r) => this.#row(r))
      // 成员都被删掉的任务不再出现在列表里（等 prune 清理）
      .filter((c) => c.members.some((id) => this.#agent(id)));
  }

  /** 只看某个助手参与的任务：不跟别人一个组，就不该看到人家的任务内容 */
  listForAgent(agentId: string): Channel[] {
    return this.list().filter((c) => c.members.includes(agentId));
  }

  /** 老板直接跟某个助手说话时：它是任务负责人（或那任务里唯一的活人）就在这一任务的副本里干 */
  async isolateForAgent(agentId: string): Promise<string | undefined> {
    if (!this.deps.worktrees) return undefined;
    const mine = this.listForAgent(agentId);
    const c = mine.find((x) => x.leadAgentId === agentId) ?? (mine.length === 1 ? mine[0] : undefined);
    if (!c || c.folders.length === 0) return undefined;
    const wt = await this.#isolate(c);
    return wt && 'path' in wt ? wt.path : undefined;
  }


  /**
   * 清掉"成员已被删除"的任务：剔除幽灵成员，一个活人都没有的任务连消息一起删。
   * 启动时和删助手时各跑一次，免得旧任务一直挂在列表里被新助手看到。
   */
  prune(): number {
    let changed = 0;
    for (const r of this.deps.db.all<ChannelRow>('SELECT * FROM channels').map((row) => row)) {
      const members = this.deps.db
        .all<{ agent_id: string }>('SELECT agent_id FROM channel_members WHERE channel_id = ? ORDER BY rowid', r.id)
        .map((x) => x.agent_id);
      const live = members.filter((id) => this.#agent(id));
      const leadOk = r.lead_agent_id === null || live.includes(r.lead_agent_id);
      if (live.length === members.length && leadOk) continue;
      if (live.length === 0) {
        this.remove(r.id);
        changed++;
        continue;
      }
      const lead = r.lead_agent_id && live.includes(r.lead_agent_id) ? r.lead_agent_id : live[0];
      this.deps.db.transact(() => {
        this.deps.db.run('DELETE FROM channel_members WHERE channel_id = ?', r.id);
        for (const m of live) this.deps.db.run('INSERT INTO channel_members (channel_id, agent_id) VALUES (?, ?)', r.id, m);
        this.deps.db.run('UPDATE channels SET lead_agent_id = ?, updated_at = ? WHERE id = ?', lead, new Date().toISOString(), r.id);
      });
      changed++;
    }
    if (changed) this.#emit();
    return changed;
  }

  get(id: string): Channel {
    const r = this.deps.db.get<ChannelRow>('SELECT * FROM channels WHERE id = ?', id);
    if (!r) throw new Error(`没有这个任务：${id}`);
    return this.#row(r);
  }

  #row(r: ChannelRow): Channel {
    const members = this.deps.db.all<{ agent_id: string }>('SELECT agent_id FROM channel_members WHERE channel_id = ? ORDER BY rowid', r.id).map((x) => x.agent_id);
    return {
      id: r.id,
      name: r.name,
      title: r.title ?? '',
      description: r.description ?? '',
      instructions: r.instructions ?? '',
      leadAgentId: r.lead_agent_id,
      members,
      folders: safeJson<string[]>(r.folders, []),
      browser: safeJson<ChannelBrowser>(r.browser, 'members'),
      keepMemory: r.keep_memory === 1,
      summary: r.summary ?? undefined,
      archived: r.archived === 1,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  create(input: Record<string, unknown>): Channel {
    const name = asString(input.name ?? '', 80).trim();
    if (!name) throw new Error('任务名称不能为空');
    const members = Array.isArray(input.members) ? input.members.map(String).filter((x) => this.#agent(x)) : [];
    if (members.length === 0) throw new Error('至少要选一个助手');
    const folders = this.#checkFolders(input.folders);
    const lead = typeof input.leadAgentId === 'string' && members.includes(input.leadAgentId) ? input.leadAgentId : members[0];
    const id = `ch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const at = new Date().toISOString();
    this.deps.db.transact(() => {
      this.deps.db.run(
        `INSERT INTO channels (id, name, title, description, instructions, lead_agent_id, folders, browser, keep_memory, summary, archived, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)`,
        id,
        name,
        asOptionalString(input.title, 120) ?? null,
        asOptionalString(input.description, 2_000) ?? null,
        asOptionalString(input.instructions, 20_000) ?? null,
        lead,
        JSON.stringify(folders),
        JSON.stringify('members'),
        input.keepMemory === true ? 1 : 0,
        at,
        at,
      );
      for (const m of members) this.deps.db.run('INSERT INTO channel_members (channel_id, agent_id) VALUES (?, ?)', id, m);
    });
    this.#grantFolders(members, folders);
    const c = this.get(id);
    this.#emit();
    return c;
  }

  update(id: string, patch: Record<string, unknown>): Channel {
    const cur = this.get(id);
    const next: Channel = { ...cur };
    if (patch.name !== undefined) {
      const n = asString(patch.name, 80).trim();
      if (!n) throw new Error('任务名称不能为空');
      next.name = n;
    }
    if (patch.title !== undefined) next.title = asOptionalString(patch.title, 120) ?? '';
    if (patch.description !== undefined) next.description = asOptionalString(patch.description, 2_000) ?? '';
    if (patch.instructions !== undefined) next.instructions = asOptionalString(patch.instructions, 20_000) ?? '';
    if (patch.keepMemory !== undefined) next.keepMemory = patch.keepMemory === true;
    if (patch.leadAgentId !== undefined) {
      const lead = asOptionalString(patch.leadAgentId, 200) ?? null;
      if (lead && !next.members.includes(lead)) throw new Error('负责人必须是任务成员');
      next.leadAgentId = lead;
    }
    if (patch.folders !== undefined) {
      next.folders = this.#checkFolders(patch.folders);
      this.#grantFolders(next.members, next.folders);
    }
    if (patch.browser !== undefined) next.browser = normalizeBrowser(patch.browser);
    if (patch.members !== undefined) {
      const members = Array.isArray(patch.members) ? patch.members.map(String).filter((x) => this.#agent(x)) : [];
      if (members.length === 0) throw new Error('至少要留一个助手');
      next.members = members;
      if (next.leadAgentId && !members.includes(next.leadAgentId)) next.leadAgentId = members[0];
      this.#grantFolders(members, next.folders);
    }
    const at = new Date().toISOString();
    this.deps.db.transact(() => {
      this.deps.db.run(
        `UPDATE channels SET name=?, title=?, description=?, instructions=?, lead_agent_id=?, folders=?, browser=?, keep_memory=?, updated_at=? WHERE id=?`,
        next.name,
        next.title || null,
        next.description || null,
        next.instructions || null,
        next.leadAgentId,
        JSON.stringify(next.folders),
        JSON.stringify(next.browser),
        next.keepMemory ? 1 : 0,
        at,
        id,
      );
      this.deps.db.run('DELETE FROM channel_members WHERE channel_id = ?', id);
      for (const m of next.members) this.deps.db.run('INSERT INTO channel_members (channel_id, agent_id) VALUES (?, ?)', id, m);
    });
    const out = this.get(id);
    this.#emit();
    return out;
  }

  remove(id: string): void {
    this.get(id);
    this.deps.db.transact(() => {
      this.deps.db.run('DELETE FROM channel_members WHERE channel_id = ?', id);
      this.deps.db.run('DELETE FROM channel_messages WHERE channel_id = ?', id);
      this.deps.db.run('DELETE FROM channels WHERE id = ?', id);
    });
    this.#emit();
  }

  messages(id: string, limit = 200): ChannelMessage[] {
    this.get(id);
    const rows = this.deps.db.all<MessageRow>('SELECT * FROM channel_messages WHERE channel_id = ? ORDER BY seq DESC LIMIT ?', id, Math.min(500, Math.max(1, limit)));
    return rows.reverse().map(toMessage);
  }

  /** 老板在任务里说话：写进任务，派给负责人（或 @ 的成员）。 */
  async send(id: string, text: string, mentionAgentId?: string): Promise<ChannelMessage> {
    const c = this.get(id);
    const body = asString(text, MAX_CHANNEL_MESSAGE).trim();
    if (!body) throw new Error('消息不能为空');
    const target = mentionAgentId && c.members.includes(mentionAgentId) ? mentionAgentId : c.leadAgentId ?? c.members[0];
    if (!target) throw new Error('这个任务里还没有助手');

    const msg = this.#append(c.id, { kind: 'owner', id: 'owner', name: '老板' }, body);
    const agent = this.#agent(target);
    if (!agent) throw new Error('任务里的助手已被删除');
    // 隔离副本：主仓库不动，助手在副本里改；建不出来就如实写进提示词，不假装隔离了
    const wt = await this.#isolate(c);
    const prompt = this.#prompt(c, body, agent, wt);
    const r = this.deps.mailbox.enqueue({ sender: { kind: 'user' }, recipientAgentIds: [agent.id], text: prompt, expectsReply: false });
    for (const d of r.deliveries) {
      this.dispatches.set(d.id, { channelId: c.id, agentId: agent.id, mode: 'reply' });
      if (wt && 'path' in wt) this.inheritCwd(d.id, wt.path);
    }
    this.deps.kick(agent.id);
    this.#touch(c.id);
    return msg;
  }

  /** 压缩上下文：真让负责人把对话总结成一段要点，存进任务（不是假装压缩）。 */
  compress(id: string): { ok: true; taskId: string } {
    const c = this.get(id);
    const target = c.leadAgentId ?? c.members[0];
    const agent = target ? this.#agent(target) : undefined;
    if (!agent) throw new Error('这个任务里还没有助手');
    const history = this.messages(id, 200);
    if (history.length === 0) throw new Error('还没有对话可压缩');
    const text = [
      `【任务：${c.name}】请把下面这段任务对话压缩成不超过 400 字的要点，保留：目标、已定结论、未决问题、涉及的文件夹与文件。只输出摘要正文。`,
      '',
      ...history.map((m) => `${m.author.name}：${m.text}`),
    ].join('\n');
    const r = this.deps.mailbox.enqueue({ sender: { kind: 'user' }, recipientAgentIds: [agent.id], text: text.slice(0, MAX_CHANNEL_MESSAGE), expectsReply: false });
    for (const d of r.deliveries) this.dispatches.set(d.id, { channelId: c.id, agentId: agent.id, mode: 'compress' });
    this.deps.kick(agent.id);
    return { ok: true, taskId: r.deliveries[0]?.id ?? '' };
  }

  /** 新对话 / 删除历史：清空任务消息（设置不变） */
  clear(id: string): void {
    this.get(id);
    this.deps.db.run('DELETE FROM channel_messages WHERE channel_id = ?', id);
    this.deps.db.run('UPDATE channels SET summary = NULL, updated_at = ? WHERE id = ?', new Date().toISOString(), id);
    this.#emit();
  }

  /** 邮箱变化时由 Studio 调用：把完成/失败的结果写回任务 */
  absorb(): void {
    if (this.dispatches.size === 0) return;
    const byAgent = new Map<string, string[]>();
    for (const [deliveryId, d] of this.dispatches) {
      const list = byAgent.get(d.agentId) ?? [];
      list.push(deliveryId);
      byAgent.set(d.agentId, list);
    }
    for (const [agentId, ids] of byAgent) {
      const deliveries = this.deps.mailbox.listDeliveries(agentId);
      for (const id of ids) {
        const d = deliveries.find((x) => x.id === id);
        if (!d) continue;
        if (d.status !== 'completed' && d.status !== 'failed' && d.status !== 'interrupted' && d.status !== 'cancelled') continue;
        const info = this.dispatches.get(id);
        this.dispatches.delete(id);
        if (!info) continue;
        const channel = this.deps.db.get<ChannelRow>('SELECT * FROM channels WHERE id = ?', info.channelId);
        if (!channel) continue;
        if (info.mode === 'compress') {
          if (d.status === 'completed' && d.answer) {
            this.deps.db.run('UPDATE channels SET summary = ?, updated_at = ? WHERE id = ?', d.answer.slice(0, 4_000), new Date().toISOString(), info.channelId);
            this.#append(info.channelId, { kind: 'system', id: 'system', name: '系统' }, `上下文已压缩（${d.answer.length} 字），后续对话会带上这段要点。`);
          } else {
            this.#append(info.channelId, { kind: 'system', id: 'system', name: '系统' }, `压缩失败：${d.error ?? d.status}`);
          }
          this.#emit();
          continue;
        }
        const agent = this.#agent(agentId);
        const name = agent?.name ?? agentId;
        if (d.status === 'completed' && d.answer) this.#append(info.channelId, { kind: 'agent', id: agentId, name }, d.answer);
        else this.#append(info.channelId, { kind: 'system', id: 'system', name: '系统' }, `${name} 没有完成：${d.error ?? d.status}`);
        this.#emit();
      }
    }
  }

  // ===== 内部 =====

  /** 确保这个任务有隔离副本（一个任务一份，任务内所有助手共用）；没有 git 仓库/没建成都会如实说明 */
  async #isolate(c: Channel): Promise<Isolation> {
    if (!this.deps.worktrees || c.folders.length === 0) return undefined;
    try {
      const st = await this.deps.worktrees.ensure(c.id);
      const one = st.items[0];
      if (one) return { path: one.path, branch: one.branch, repo: one.repo };
      return { failed: st.error ?? st.skipped[0]?.reason ?? '任务的文件夹里没有可用的 git 仓库' };
    } catch (e) {
      this.deps.log(`隔离副本没建成（${c.name}）：${(e as Error).message}`);
      return { failed: (e as Error).message };
    }
  }

  #prompt(c: Channel, text: string, agent: AgentConfig, wt?: Isolation): string {
    const history = this.messages(c.id, MAX_SEEN);
    const names = c.members.map((m) => this.#agent(m)?.name ?? m);
    const lead = c.leadAgentId ? this.#agent(c.leadAgentId)?.name ?? c.leadAgentId : '（未指定）';
    const lines = [
      `【任务：${c.name}】${c.title ? `（${c.title}）` : ''}`,
      c.description ? `任务说明：${c.description}` : '',
      c.instructions ? `任务指令：${c.instructions}` : '',
      `成员：${names.join('、')}；负责人：${lead}`,
      c.folders.length ? `工作文件夹：${c.folders.join('；')}（读写这些目录内的文件是允许的）` : '工作文件夹：未指定',
      // 隔离副本：能建就明说在哪干活；建不出来也照实说，不让助手以为自己在改隔离区其实是主仓库
      wt && 'path' in wt ? `隔离副本（就在这里面改）：${wt.path}（分支 ${wt.branch}）；主仓库 ${wt.repo} 不要动，读写文件、跑命令都用这个目录` : '',
      wt && 'failed' in wt ? `隔离副本：这次没建成（${wt.failed}），就在上面的任务文件夹里干活，不要自己乱建目录` : '',
      c.summary ? `此前对话摘要：${c.summary}` : '',
      '',
      history.length ? `最近对话：\n${history.map((m) => `${m.author.name}：${m.text}`).join('\n')}` : '',
      '',
      `以上是任务背景。你现在的身份是「${agent.name}」，请在任务里回答老板。`,
      `你是负责人时，可以协调其他成员（用 send_message），并把结论回给老板。`,
      '',
      `老板说：${text}`,
    ];
    return lines.filter(Boolean).join('\n');
  }

  #append(channelId: string, author: ChannelMessage['author'], text: string): ChannelMessage {
    const seq = (this.deps.db.get<{ n: number }>('SELECT COALESCE(MAX(seq), 0) AS n FROM channel_messages WHERE channel_id = ?', channelId)?.n ?? 0) + 1;
    const id = `cm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const at = new Date().toISOString();
    this.deps.db.run('INSERT INTO channel_messages (id, channel_id, seq, author_kind, author_id, author_name, text, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, channelId, seq, author.kind, author.id, author.name, text, at);
    const m: ChannelMessage = { id, channelId, seq, author, text, at };
    this.deps.bus.emit({ type: 'channel-message', channelId, message: m });
    return m;
  }

  #touch(id: string): void {
    this.deps.db.run('UPDATE channels SET updated_at = ? WHERE id = ?', new Date().toISOString(), id);
    this.#emit();
  }

  #emit(): void {
    this.deps.bus.emit({ type: 'channels-changed', channels: this.list() });
  }

  #agent(id: string): AgentConfig | undefined {
    return this.deps.agents.get(id);
  }

  /** 任务文件夹：必须是已存在的目录（绝对路径） */
  #checkFolders(v: unknown): string[] {
    if (v === undefined) return [];
    if (!Array.isArray(v)) throw new Error('文件夹格式不对');
    const out: string[] = [];
    for (const raw of v.slice(0, 20)) {
      const p = String(raw).trim();
      if (!p) continue;
      if (!path.isAbsolute(p)) throw new Error(`文件夹必须是绝对路径：${p}`);
      let st: fs.Stats;
      try {
        st = fs.statSync(p);
      } catch {
        throw new Error(`文件夹不存在或无法访问：${p}`);
      }
      if (!st.isDirectory()) throw new Error(`不是文件夹：${p}`);
      out.push(path.resolve(p));
    }
    return [...new Set(out)];
  }

  /** 把任务文件夹真正加进成员的允许目录（授权是实际生效的，不是提示词） */
  #grantFolders(members: string[], folders: string[]): void {
    if (folders.length === 0) return;
    for (const id of members) {
      const a = this.#agent(id);
      if (!a) continue;
      const set = new Set([...a.additionalFolders, ...folders].map((x) => path.resolve(x)));
      if (set.size === a.additionalFolders.length) continue;
      this.deps.agents.update(id, { additionalFolders: [...set] });
    }
  }
}

function toMessage(r: MessageRow): ChannelMessage {
  return {
    id: r.id,
    channelId: r.channel_id,
    seq: r.seq,
    author: { kind: (r.author_kind as ChannelMessage['author']['kind']) ?? 'system', id: r.author_id ?? '', name: r.author_name ?? '' },
    text: r.text,
    at: r.at,
  };
}

function safeJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeBrowser(v: unknown): ChannelBrowser {
  if (v === 'members' || v === 'none') return v;
  if (v && typeof v === 'object' && typeof (v as { agentId?: unknown }).agentId === 'string') return { agentId: (v as { agentId: string }).agentId };
  return 'members';
}