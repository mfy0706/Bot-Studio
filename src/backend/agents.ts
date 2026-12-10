// Agent 存储：agent 记录以 JSON 存进投影（新增字段不需要迁移），变更先写事件。
import fs from 'node:fs';
import path from 'node:path';
import type { AgentConfig, AgentGroup, ProviderId, AccessLevel, Thread } from '../shared/types.js';
import { newId, now } from '../shared/utils.js';
import type { Db } from './db.js';
import { AGENT_DIR } from './knowledge.js';

export interface AgentPaths {
  agentsRoot: string;
  sharedRoot: string;
}

export interface CreateAgentInput {
  name: string;
  /** assistant = 助手（模型接口）；bot = 由 CLI 干活、你在 Studio 里看内容 */
  kind?: 'assistant' | 'bot';
  title?: string;
  description?: string;
  instructions?: string;
  provider?: ProviderId;
  model?: string;
  /** 绑定的内置接口 id（空 = 跟随当前启用的接口） */
  profileId?: string;
  /** 这个助手的上下文预算覆盖（空 = 跟全局设置） */
  contextBudgetChars?: number;
  /** 这个助手的压缩触发线覆盖（空 = 跟全局设置） */
  compactTriggerChars?: number;
  /** 每段工具步数上限覆盖（空 = 跟全局设置） */
  maxToolRounds?: number;
  /** 跑满步数后自动续跑（默认关） */
  autoContinue?: boolean;
  reasoningEffort?: string;
  access?: AccessLevel;
  additionalFolders?: string[];
  allowAutomation?: boolean;
  workspacePath?: string;
  /** 这个助手加入的插件 id（工作区 plugins/ 里各有一份副本） */
  plugins?: string[];
}

export type UpdateAgentInput = Partial<CreateAgentInput> & {
  pinned?: boolean;
  muted?: boolean;
  hidden?: boolean;
  unread?: boolean;
  groupId?: string | null;
};

export class AgentStore {
  constructor(
    private readonly db: Db,
    readonly paths: AgentPaths,
    private readonly defaults: { provider: ProviderId; model: string },
  ) {
    fs.mkdirSync(paths.agentsRoot, { recursive: true });
    fs.mkdirSync(paths.sharedRoot, { recursive: true });
  }

  list(): AgentConfig[] {
    return this.db
      .all<{ json: string }>('SELECT json FROM agents ORDER BY sort_order, updated_at')
      .map((r) => JSON.parse(r.json) as AgentConfig);
  }

  get(id: string): AgentConfig | undefined {
    const r = this.db.get<{ json: string }>('SELECT json FROM agents WHERE id = ?', id);
    return r ? (JSON.parse(r.json) as AgentConfig) : undefined;
  }

  require(id: string): AgentConfig {
    const a = this.get(id);
    if (!a) throw new Error(`找不到 agent：${id}`);
    return a;
  }

  create(input: CreateAgentInput): AgentConfig {
    const id = newId('agent');
    const workspacePath = input.workspacePath || path.join(this.paths.agentsRoot, id);
    fs.mkdirSync(workspacePath, { recursive: true });
    const at = now();
    const agent: AgentConfig = {
      id,
      name: input.name.trim() || '新队友',
      kind: input.kind ?? 'assistant',
      title: input.title,
      description: input.description,
      instructions: input.instructions,
      provider: input.provider ?? this.defaults.provider,
      model: input.model ?? this.defaults.model,
      profileId: input.profileId,
      reasoningEffort: input.reasoningEffort,
      access: input.access ?? 'workspace',
      contextBudgetChars:
        typeof input.contextBudgetChars === 'number' && input.contextBudgetChars >= 4_000
          ? Math.min(1_000_000, Math.round(input.contextBudgetChars))
          : undefined,
      compactTriggerChars:
        typeof input.compactTriggerChars === 'number' && input.compactTriggerChars >= 4_000
          ? Math.min(1_000_000, Math.round(input.compactTriggerChars))
          : undefined,
      maxToolRounds:
        typeof input.maxToolRounds === 'number' && Number.isFinite(input.maxToolRounds)
          ? Math.min(200, Math.max(4, Math.round(input.maxToolRounds)))
          : undefined,
      autoContinue: input.autoContinue === true,
      workspacePath,
      additionalFolders: input.additionalFolders ?? [],
      allowAutomation: input.allowAutomation ?? false,
      plugins: input.plugins ?? [],
      createdAt: at,
      updatedAt: at,
    };
    const order = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM agents')!.n;
    this.ensureWorkspace(agent);
    this.db.transact(() => {
      this.db.dispatch('agent', id, 'agent-created', agent);
      this.#upsert(agent, order);
    });
    return agent;
  }

  /**
   * 工作区里补齐"助手自己的文件"：.botstudio/{MEMORY.md,skills,plugins}。
   * 老板打开目录就能看到，不用等第一次使用才长出来；只读盘/无权限时不阻塞列表。
   */
  ensureWorkspace(agent: AgentConfig): void {
    try {
      const dir = path.join(agent.workspacePath, AGENT_DIR);
      fs.mkdirSync(path.join(dir, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
      this.#migrateLegacy(agent.workspacePath, dir);
      const mem = path.join(dir, 'MEMORY.md');
      if (!fs.existsSync(mem)) {
        fs.writeFileSync(mem, `# 长期记忆\n\n> 这是「${agent.name}」的长期记忆：重要结论、约定、踩过的坑写在这里（助手会用 remember 追加）。\n`, 'utf8');
      }
    } catch {
      // 工作区在只读盘/无权限：照常返回，别因为补文件失败打不开助手
    }
  }

  /**
   * 老版本把 MEMORY.md / skills / plugins 放在工作区根目录：搬进 .botstudio，根目录保持干净。
   * 只搬"确定是我们自己的"东西（技能要有 SKILL.md，插件要有 plugin.json），
   * 免得把老板项目里恰好叫 skills/、plugins/ 的目录误搬走。
   */
  #migrateLegacy(ws: string, dir: string): void {
    const mem = path.join(ws, 'MEMORY.md');
    const newMem = path.join(dir, 'MEMORY.md');
    if (fs.existsSync(mem) && !fs.existsSync(newMem)) {
      try {
        fs.renameSync(mem, newMem);
      } catch {
        try {
          fs.copyFileSync(mem, newMem);
        } catch {
          // 跨盘/占用就留着，不影响使用
        }
      }
    }
    const moveMarked = (name: 'skills' | 'plugins', marker: string) => {
      const from = path.join(ws, name);
      if (!fs.existsSync(from)) return;
      const to = path.join(dir, name);
      for (const e of fs.readdirSync(from, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        if (!fs.existsSync(path.join(from, e.name, marker))) continue;
        const dst = path.join(to, e.name);
        if (fs.existsSync(dst)) continue;
        try {
          fs.renameSync(path.join(from, e.name), dst);
        } catch {
          // 搬不动就留着，下次再试
        }
      }
      try {
        if (!fs.readdirSync(from).length) fs.rmdirSync(from);
      } catch {
        // 非空/占用就保留旧目录
      }
    };
    moveMarked('skills', 'SKILL.md');
    moveMarked('plugins', 'plugin.json');
  }

  update(id: string, patch: UpdateAgentInput): AgentConfig {
    const prev = this.require(id);
    const next: AgentConfig = {
      ...prev,
      ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
      id,
      createdAt: prev.createdAt,
      updatedAt: now(),
    };
    if (patch.name !== undefined) next.name = next.name.trim() || prev.name;
    // 上下文预算覆盖：表单可能传来字符串，统一转数字；非法就删掉（该助手回退跟全局）
    if (next.contextBudgetChars !== undefined) {
      const n = typeof next.contextBudgetChars === 'string' ? Number(next.contextBudgetChars) : next.contextBudgetChars;
      if (typeof n === 'number' && Number.isFinite(n) && n >= 4_000) next.contextBudgetChars = Math.min(1_000_000, Math.round(n));
      else delete next.contextBudgetChars;
    }
    // 压缩触发线覆盖：同预算一样归一化
    if (next.compactTriggerChars !== undefined) {
      const n = typeof next.compactTriggerChars === 'string' ? Number(next.compactTriggerChars) : next.compactTriggerChars;
      if (typeof n === 'number' && Number.isFinite(n) && n >= 4_000) next.compactTriggerChars = Math.min(1_000_000, Math.round(n));
      else delete next.compactTriggerChars;
    }
    // 每段步数上限覆盖：4～200
    if (next.maxToolRounds !== undefined) {
      const n = typeof next.maxToolRounds === 'string' ? Number(next.maxToolRounds) : next.maxToolRounds;
      if (typeof n === 'number' && Number.isFinite(n)) next.maxToolRounds = Math.min(200, Math.max(4, Math.round(n)));
      else delete next.maxToolRounds;
    }
    // 自动续跑开关：只认 true/false，其他一律按关
    if (next.autoContinue !== undefined) next.autoContinue = next.autoContinue === true;
    this.db.transact(() => {
      this.db.dispatch('agent', id, 'agent-updated', { before: prev, after: next });
      this.#upsert(next);
    });
    return next;
  }

  delete(id: string): void {
    this.require(id);
    this.db.transact(() => {
      this.db.dispatch('agent', id, 'agent-deleted', { id });
      this.db.run('DELETE FROM agents WHERE id = ?', id);
    });
  }

  /** 复制助手：配置 + 记忆 + 技能，工作区独立；分组也跟着走 */
  duplicate(id: string): AgentConfig {
    const src = this.require(id);
    const copy = this.create({
      name: `${src.name} 副本`,
      title: src.title,
      description: src.description,
      instructions: src.instructions,
      provider: src.provider,
      model: src.model,
      reasoningEffort: src.reasoningEffort,
      access: src.access,
      additionalFolders: [...src.additionalFolders],
      allowAutomation: src.allowAutomation,
      plugins: [...(src.plugins ?? [])],
    });
    try {
      const srcDir = path.join(src.workspacePath, AGENT_DIR);
      if (fs.existsSync(srcDir)) fs.cpSync(srcDir, path.join(copy.workspacePath, AGENT_DIR), { recursive: true });
      const plugins = path.join(src.workspacePath, 'plugins');
      if (fs.existsSync(plugins)) fs.cpSync(plugins, path.join(copy.workspacePath, 'plugins'), { recursive: true, filter: (s) => !/[\\/]\.removed([\\/]|$)/.test(s) });
    } catch (e) {
      // 复制文件失败不该让整个复制失败：配置已经建好了，如实报给上层
      throw new Error(`助手已创建（${copy.id}），但复制记忆/技能失败：${(e as Error).message}`);
    }
    if (src.groupId) return this.update(copy.id, { groupId: src.groupId });
    return copy;
  }

  // ===== 分组（左栏"移动到"的目标） =====
  listGroups(): AgentGroup[] {
    return this.db.all<{ id: string; name: string; sort_order: number; created_at: string }>('SELECT * FROM agent_groups ORDER BY sort_order, created_at')
      .map((r) => ({ id: r.id, name: r.name, sortOrder: r.sort_order, createdAt: r.created_at }));
  }

  createGroup(name: string): AgentGroup {
    const n = name.trim().slice(0, 60);
    if (!n) throw new Error('分组名称不能为空');
    const id = newId('grp');
    const at = now();
    const order = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM agent_groups')!.n;
    this.db.run('INSERT INTO agent_groups (id, name, sort_order, created_at) VALUES (?, ?, ?, ?)', id, n, order, at);
    return { id, name: n, sortOrder: order, createdAt: at };
  }

  renameGroup(id: string, name: string): AgentGroup {
    const n = name.trim().slice(0, 60);
    if (!n) throw new Error('分组名称不能为空');
    this.db.run('UPDATE agent_groups SET name = ? WHERE id = ?', n, id);
    const g = this.listGroups().find((x) => x.id === id);
    if (!g) throw new Error(`没有这个分组：${id}`);
    return g;
  }

  deleteGroup(id: string): void {
    this.db.transact(() => {
      // 成员回到"未分组"，不删助手
      for (const a of this.list()) if (a.groupId === id) this.update(a.id, { groupId: null });
      this.db.run('DELETE FROM agent_groups WHERE id = ?', id);
    });
  }

  #upsert(agent: AgentConfig, order?: number) {
    const json = JSON.stringify(agent);
    const exists = this.db.get<{ sort_order: number }>('SELECT sort_order FROM agents WHERE id = ?', agent.id);
    if (exists) {
      this.db.run('UPDATE agents SET name = ?, json = ?, updated_at = ? WHERE id = ?', agent.name, json, now(), agent.id);
    } else {
      this.db.run(
        'INSERT INTO agents (id, name, sort_order, updated_at, json) VALUES (?, ?, ?, ?, ?)',
        agent.id,
        agent.name,
        order ?? 0,
        now(),
        json,
      );
    }
  }

  /** 每个 agent 一个主线程（首轮消息时创建） */
  ensureThread(agentId: string): string {
    const existing = this.db.get<{ id: string }>('SELECT id FROM threads WHERE agent_id = ? ORDER BY created_at LIMIT 1', agentId);
    if (existing) return existing.id;
    const id = newId('thread');
    this.db.transact(() => {
      this.db.dispatch('thread', id, 'thread-created', { agentId });
      this.db.run('INSERT INTO threads (id, agent_id, title, created_at) VALUES (?, ?, ?, ?)', id, agentId, '主对话', now());
    });
    return id;
  }

  thread(agentId: string): string | undefined {
    return this.db.get<{ id: string }>('SELECT id FROM threads WHERE agent_id = ? ORDER BY created_at LIMIT 1', agentId)?.id;
  }

  listThreads(agentId: string): Thread[] {
    return this.db.all<{ id: string; title: string | null; created_at: string }>('SELECT id, title, created_at FROM threads WHERE agent_id = ? ORDER BY created_at, rowid', agentId)
      .map((r, i) => ({ id: r.id, agentId, title: r.title ?? (i === 0 ? '主对话' : '对话'), createdAt: r.created_at }));
  }

  createThread(agentId: string, title = '新对话', parentTurnId?: string): Thread {    const id = newId('thread');
    const createdAt = now();
    this.db.transact(() => {
      this.db.dispatch('thread', id, 'thread-created', { agentId, title, parentTurnId });
      this.db.run('INSERT INTO threads (id, agent_id, title, created_at) VALUES (?, ?, ?, ?)', id, agentId, title, createdAt);
    });
    return { id, agentId, title, parentTurnId, createdAt };
  }

  /** 删除一个对话（线程）：主对话不许删；会一并删掉它的消息与会话绑定 */
  deleteThread(threadId: string): { agentId: string; threads: Thread[] } {
    const row = this.db.get<{ agent_id: string }>('SELECT agent_id FROM threads WHERE id = ?', threadId);
    if (!row) throw new Error(`没有这个对话：${threadId}`);
    const first = this.db.get<{ id: string }>('SELECT id FROM threads WHERE agent_id = ? ORDER BY created_at, rowid LIMIT 1', row.agent_id);
    if (first?.id === threadId) throw new Error('主对话不能删除');
    this.db.transact(() => {
      this.db.run('DELETE FROM messages WHERE thread_id = ?', threadId);
      this.db.run('DELETE FROM provider_sessions WHERE thread_id = ?', threadId);
      this.db.run('DELETE FROM threads WHERE id = ?', threadId);
      this.db.dispatch('thread', threadId, 'thread-deleted', { agentId: row.agent_id });
    });
    return { agentId: row.agent_id, threads: this.listThreads(row.agent_id) };
  }

  // provider 会话绑定：下一轮用它恢复上下文；切 provider 时旧的置 inactive。
  bindSession(threadId: string, provider: string, externalSessionId: string, model?: string) {
    this.db.transact(() => {
      this.db.run(
        `UPDATE provider_sessions SET state = 'inactive', updated_at = ? WHERE thread_id = ? AND state = 'active'`,
        now(),
        threadId,
      );
      this.db.run(
        `INSERT INTO provider_sessions (thread_id, provider, external_session_id, model, state, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?)
         ON CONFLICT(provider, external_session_id) DO UPDATE SET thread_id = excluded.thread_id, model = excluded.model, state = 'active', updated_at = excluded.updated_at`,
        threadId,
        provider,
        externalSessionId,
        model ?? null,
        now(),
      );
      this.db.dispatch('thread', threadId, 'session-bound', { provider, externalSessionId, model });
    });
  }

  activeSession(threadId: string, provider: string): { externalSessionId: string; model?: string } | undefined {
    const r = this.db.get<{ external_session_id: string; model: string | null }>(
      `SELECT external_session_id, model FROM provider_sessions WHERE thread_id = ? AND provider = ? AND state = 'active'`,
      threadId,
      provider,
    );
    return r ? { externalSessionId: r.external_session_id, model: r.model ?? undefined } : undefined;
  }

  clearSessions(threadId: string) {
    this.db.transact(() => {
      this.db.run(`UPDATE provider_sessions SET state = 'inactive', updated_at = ? WHERE thread_id = ?`, now(), threadId);
      this.db.dispatch('thread', threadId, 'sessions-cleared', {});
    });
  }
}
