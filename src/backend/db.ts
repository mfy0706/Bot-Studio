// 存储：SQLite（Node 自带 node:sqlite，不装原生依赖）。
// 设计：命令日志 events 表是事实来源；agents/messages/deliveries 等是"读投影"，
// 在同一个事务里先写事件、再改投影，崩溃不会出现"事件写了、投影没写"的半截状态。
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  aggregate TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_agg ON events(aggregate, aggregate_id, seq);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  title TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS threads_agent ON threads(agent_id);

CREATE TABLE IF NOT EXISTS thread_summaries (
  thread_id TEXT PRIMARY KEY,
  upto_message_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  dropped INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_sessions (
  thread_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  external_session_id TEXT NOT NULL,
  model TEXT,
  state TEXT NOT NULL DEFAULT 'active',
  updated_at TEXT NOT NULL,
  UNIQUE(provider, external_session_id)
);
CREATE INDEX IF NOT EXISTS provider_sessions_thread ON provider_sessions(thread_id, state);

CREATE TABLE IF NOT EXISTS turns (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  delivery_id TEXT,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  answer TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS turns_agent ON turns(agent_id, started_at);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT,
  agent_id TEXT NOT NULL,
  author_kind TEXT NOT NULL,
  sender_agent_id TEXT,
  text TEXT NOT NULL,
  at TEXT NOT NULL,
  reply_to TEXT,
  client_message_id TEXT,
  expects_reply INTEGER NOT NULL DEFAULT 0,
  json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_agent ON messages(agent_id, at);

CREATE TABLE IF NOT EXISTS deliveries (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  status TEXT NOT NULL,
  position INTEGER,
  turn_id TEXT,
  error TEXT,
  answer TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS deliveries_agent ON deliveries(agent_id, position);

CREATE TABLE IF NOT EXISTS idempotency (
  key TEXT PRIMARY KEY,
  receipt TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS queue_state (
  agent_id TEXT PRIMARY KEY,
  paused INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS transfers (
  id TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 派活：谁让谁交什么、交到哪一步（状态由 runtime 按投递自动推进）
CREATE TABLE IF NOT EXISTS assignments (
  id TEXT PRIMARY KEY,
  task_id TEXT,
  assigner_id TEXT NOT NULL,
  assignee_id TEXT NOT NULL,
  title TEXT NOT NULL,
  spec TEXT NOT NULL,
  status TEXT NOT NULL,
  delivery_id TEXT,
  evidence TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS assignments_assignee ON assignments(assignee_id, status);
CREATE INDEX IF NOT EXISTS assignments_delivery ON assignments(delivery_id);

-- 任务隔离副本（git worktree）：一个任务一份，任务里的助手都在里面改，主仓库不动
CREATE TABLE IF NOT EXISTS task_worktrees (
  task_id TEXT NOT NULL,
  repo TEXT NOT NULL,
  path TEXT NOT NULL,
  branch TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (task_id, repo)
);

-- 改动行内批注：按「文件 + 行」记，老板确认后整批回传给执行者
CREATE TABLE IF NOT EXISTS diff_notes (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  repo TEXT NOT NULL,
  file TEXT NOT NULL,
  side TEXT NOT NULL,
  line INTEGER NOT NULL,
  line_text TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  author TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS diff_notes_task ON diff_notes(task_id, status);

-- 候选规则（自动学习）：老板纠正/打回原因提炼出来的规矩，确认后才写进 MEMORY.md
CREATE TABLE IF NOT EXISTS learn_candidates (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  text TEXT NOT NULL,
  quote TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL,
  source_ref TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS learn_candidates_agent ON learn_candidates(agent_id, status);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  title TEXT,
  description TEXT,
  instructions TEXT,
  lead_agent_id TEXT,
  folders TEXT NOT NULL DEFAULT '[]',
  browser TEXT NOT NULL DEFAULT '{"kind":"members"}',
  keep_memory INTEGER NOT NULL DEFAULT 0,
  summary TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS channel_members (
  channel_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  PRIMARY KEY (channel_id, agent_id)
);

CREATE TABLE IF NOT EXISTS channel_messages (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  author_kind TEXT NOT NULL,
  author_id TEXT,
  author_name TEXT,
  text TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS channel_messages_channel ON channel_messages(channel_id, seq);

CREATE TABLE IF NOT EXISTS library_archives (
  path TEXT PRIMARY KEY,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  agent_id TEXT,
  nodes TEXT NOT NULL,
  edges TEXT NOT NULL,
  strokes TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  status TEXT NOT NULL,
  steps TEXT NOT NULL,
  inputs TEXT,
  outputs TEXT,
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  ms INTEGER
);
CREATE INDEX IF NOT EXISTS workflow_runs_wf ON workflow_runs(workflow_id, started_at DESC);

-- Token 用量：一轮一条（同 turn_id 重写），压缩等旁路调用也记一条
CREATE TABLE IF NOT EXISTS usage_events (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT,
  profile_id TEXT,
  thread_id TEXT,
  source TEXT NOT NULL DEFAULT 'turn',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS usage_events_at ON usage_events(at);
CREATE INDEX IF NOT EXISTS usage_events_agent ON usage_events(agent_id, at);
CREATE INDEX IF NOT EXISTS usage_events_profile ON usage_events(profile_id);
`;

export interface EventRow {
  seq: number;
  at: string;
  aggregate: string;
  aggregate_id: string;
  type: string;
  payload: string;
}

export type Param = string | number | bigint | null | Uint8Array;

export class Db {
  readonly file: string;
  private readonly sqlite: DatabaseSync;
  private depth = 0;

  constructor(file: string) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.sqlite = new DatabaseSync(file);
    this.sqlite.exec('PRAGMA journal_mode = WAL;');
    this.sqlite.exec(SCHEMA);
    // 增量迁移：老库没有 title 列（线程标题）时补上
    const cols = this.sqlite.prepare('PRAGMA table_info(threads)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'title')) this.sqlite.exec('ALTER TABLE threads ADD COLUMN title TEXT');
    // 工作流：新增说明/默认助手；运行记录补输入、产出与耗时
    const wfCols = this.sqlite.prepare('PRAGMA table_info(workflows)').all() as Array<{ name: string }>;
    if (!wfCols.some((c) => c.name === 'description')) this.sqlite.exec('ALTER TABLE workflows ADD COLUMN description TEXT');
    if (!wfCols.some((c) => c.name === 'agent_id')) this.sqlite.exec('ALTER TABLE workflows ADD COLUMN agent_id TEXT');
    const runCols = this.sqlite.prepare('PRAGMA table_info(workflow_runs)').all() as Array<{ name: string }>;
    if (!runCols.some((c) => c.name === 'inputs')) this.sqlite.exec('ALTER TABLE workflow_runs ADD COLUMN inputs TEXT');
    if (!runCols.some((c) => c.name === 'outputs')) this.sqlite.exec('ALTER TABLE workflow_runs ADD COLUMN outputs TEXT');
    if (!runCols.some((c) => c.name === 'finished_at')) this.sqlite.exec('ALTER TABLE workflow_runs ADD COLUMN finished_at TEXT');
    if (!runCols.some((c) => c.name === 'ms')) this.sqlite.exec('ALTER TABLE workflow_runs ADD COLUMN ms INTEGER');
  }

  prepare(sql: string): StatementSync {
    return this.sqlite.prepare(sql);
  }

  all<T>(sql: string, ...params: Param[]): T[] {
    return this.sqlite.prepare(sql).all(...params.map((p) => (p === undefined ? null : p))) as T[];
  }

  get<T>(sql: string, ...params: Param[]): T | undefined {
    return this.sqlite.prepare(sql).get(...params.map((p) => (p === undefined ? null : p))) as T | undefined;
  }

  run(sql: string, ...params: Param[]): { changes: number } {
    const r = this.sqlite.prepare(sql).run(...params.map((p) => (p === undefined ? null : p)));
    return { changes: Number(r.changes) };
  }

  // 事务可嵌套：内层直接复用外层事务。
  transact<T>(fn: () => T): T {
    if (this.depth > 0) {
      this.depth += 1;
      try {
        return fn();
      } finally {
        this.depth -= 1;
      }
    }
    this.sqlite.exec('BEGIN');
    this.depth = 1;
    try {
      const r = fn();
      this.sqlite.exec('COMMIT');
      return r;
    } catch (e) {
      this.sqlite.exec('ROLLBACK');
      throw e;
    } finally {
      this.depth = 0;
    }
  }

  /** 写一条事件（事实），返回序号。调用方应在同一事务里更新投影。 */
  dispatch(aggregate: string, aggregateId: string, type: string, payload: unknown): number {
    const r = this.run(
      'INSERT INTO events (at, aggregate, aggregate_id, type, payload) VALUES (?, ?, ?, ?, ?)',
      new Date().toISOString(),
      aggregate,
      aggregateId,
      type,
      JSON.stringify(payload ?? null),
    );
    return Number(this.get<{ seq: number }>('SELECT last_insert_rowid() AS seq')!.seq);
  }

  events(aggregate: string, aggregateId: string, afterSeq = 0): EventRow[] {
    return this.all<EventRow>(
      'SELECT * FROM events WHERE aggregate = ? AND aggregate_id = ? AND seq > ? ORDER BY seq',
      aggregate,
      aggregateId,
      afterSeq,
    );
  }

  private closed = false;

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      // WAL 模式：先 checkpoint 再关，避免留下 -wal/-shm 让数据目录被占用
      this.sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // 有别的连接时 checkpoint 可能失败，不影响关闭
    }
    this.sqlite.close();
  }
}

export function openDb(dataDir: string): Db {
  return new Db(path.join(dataDir, 'studio.db'));
}
