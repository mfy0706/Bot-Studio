// 自动化任务（日程）：到点给某个助手发一条消息，跑完把它的回答摘要留成一条"备注"。
// cron 用 croner 解析；保存时先校验；每次运行都落一条 routine_runs，日历按天展示（对齐 OpenBot 的 Schedule）。
import { Cron } from 'croner';
import type { Delivery, Routine, RoutineCalendar, RoutineRun } from '../shared/types.js';
import { asOptionalString, asString, newId, now } from '../shared/utils.js';
import type { Db } from './db.js';

export interface SaveRoutineInput {
  id?: string;
  agentId: string;
  name: string;
  prompt: string;
  cron: string;
  enabled: boolean;
  isolated?: boolean;
}

interface RunRow {
  id: string;
  routine_id: string;
  agent_id: string;
  scheduled_for: string;
  status: string;
  summary: string | null;
  error: string | null;
}

const SUMMARY_MAX = 160;

export class Routines {
  private readonly jobs = new Map<string, Cron>();
  /** deliveryId → runId（等这一轮跑完写备注） */
  private readonly pending = new Map<string, string>();

  constructor(
    private readonly db: Db,
    private readonly onChange: (agentId: string, routines: Routine[]) => void,
    private readonly fire: (r: Routine, runId: string) => Promise<string[]>,
    private readonly listDeliveries: (agentId: string) => Delivery[],
  ) {}

  #tables() {
    this.db.run(`CREATE TABLE IF NOT EXISTS routines (
      id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, created_at TEXT NOT NULL, json TEXT NOT NULL
    )`);
    this.db.run(`CREATE TABLE IF NOT EXISTS routine_runs (
      id TEXT PRIMARY KEY,
      routine_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      scheduled_for TEXT NOT NULL,
      status TEXT NOT NULL,
      summary TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(routine_id, scheduled_for)
    )`);
    this.db.run('CREATE INDEX IF NOT EXISTS routine_runs_at ON routine_runs(scheduled_for)');
  }

  list(agentId?: string): Routine[] {
    this.#tables();
    const rows = agentId
      ? this.db.all<{ json: string }>('SELECT json FROM routines WHERE agent_id = ? ORDER BY created_at', agentId)
      : this.db.all<{ json: string }>('SELECT json FROM routines ORDER BY created_at');
    return rows.map((r) => JSON.parse(r.json) as Routine).map((r) => ({ ...r, nextRunAt: this.jobs.get(r.id)?.nextRun()?.toISOString() ?? r.nextRunAt }));
  }

  validateCron(expr: string): string | null {
    try {
      new Cron(expr, { paused: true, name: 'validate' }).stop();
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }

  save(input: SaveRoutineInput): Routine {
    this.#tables();
    const cron = asString(input.cron, 100).trim();
    const err = this.validateCron(cron);
    if (err) throw new Error(`cron 表达式不合法：${err}`);
    const prompt = asString(input.prompt, 20_000);
    if (!prompt.trim()) throw new Error('要发送的消息不能为空');
    const prev = input.id ? this.list().find((r) => r.id === input.id) : undefined;
    const r: Routine = {
      id: input.id ?? newId('routine'),
      agentId: asString(input.agentId, 200),
      name: asOptionalString(input.name, 80) ?? '自动化任务',
      prompt,
      cron,
      enabled: input.enabled !== false,
      isolated: input.isolated === true,
      createdAt: prev?.createdAt ?? now(),
      lastRunAt: prev?.lastRunAt,
      lastStatus: prev?.lastStatus,
      lastError: prev?.lastError,
    };
    this.db.transact(() => {
      this.db.run(
        'INSERT INTO routines (id, agent_id, created_at, json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, agent_id = excluded.agent_id',
        r.id, r.agentId, r.createdAt, JSON.stringify(r),
      );
      this.db.dispatch('routine', r.id, prev ? 'routine-updated' : 'routine-created', r);
    });
    this.#schedule(r);
    this.#emit(r.agentId);
    return this.#withNext(r);
  }

  delete(id: string): void {
    const r = this.list().find((x) => x.id === id);
    if (!r) return;
    this.jobs.get(id)?.stop();
    this.jobs.delete(id);
    this.db.transact(() => {
      this.db.run('DELETE FROM routines WHERE id = ?', id);
      this.db.run('DELETE FROM routine_runs WHERE routine_id = ?', id);
      this.db.dispatch('routine', id, 'routine-deleted', { id, agentId: r.agentId });
    });
    this.#emit(r.agentId);
  }

  /** 立即运行一次（记一条 manual 运行） */
  async runNow(id: string): Promise<void> {
    const r = this.list().find((x) => x.id === id);
    if (!r) throw new Error('找不到这个自动化任务');
    await this.#trigger(r, true);
  }

  /** 日历：范围内已有运行 + 每个任务的下一次计划 */
  calendar(from: string, to: string): RoutineCalendar {
    this.#tables();
    const routines = this.list();
    const rows = this.db.all<RunRow>(
      'SELECT * FROM routine_runs WHERE scheduled_for >= ? AND scheduled_for <= ? ORDER BY scheduled_for',
      from,
      to,
    );
    const runs: RoutineRun[] = rows.map(toRun);
    for (const r of routines) {
      const next = this.jobs.get(r.id)?.nextRun()?.toISOString() ?? r.nextRunAt;
      if (!next || next < from || next > to) continue;
      runs.push({ id: `sched-${r.id}-${next}`, routineId: r.id, agentId: r.agentId, scheduledFor: next, status: 'scheduled' });
    }
    return { routines, runs };
  }

  runs(routineId: string, limit = 50): RoutineRun[] {
    this.#tables();
    return this.db
      .all<RunRow>('SELECT * FROM routine_runs WHERE routine_id = ? ORDER BY scheduled_for DESC LIMIT ?', routineId, Math.min(200, Math.max(1, limit)))
      .map(toRun);
  }

  /** 邮投变化时调用：把跑完的结果写成备注 */
  absorb(agentId: string): void {
    if (this.pending.size === 0) return;
    const deliveries = this.listDeliveries(agentId);
    let changed = false;
    for (const d of deliveries) {
      const runId = this.pending.get(d.id);
      if (!runId) continue;
      if (d.status !== 'completed' && d.status !== 'failed' && d.status !== 'interrupted' && d.status !== 'cancelled') continue;
      this.pending.delete(d.id);
      const status = d.status === 'completed' ? 'succeeded' : d.status === 'interrupted' ? 'interrupted' : 'failed';
      const summary = d.answer ? clip(d.answer) : undefined;
      this.db.run(
        'UPDATE routine_runs SET status = ?, summary = ?, error = ?, updated_at = ? WHERE id = ?',
        status,
        summary ?? null,
        d.error ?? null,
        now(),
        runId,
      );
      changed = true;
    }
    if (changed) {
      const affected = new Set(this.db.all<{ agent_id: string }>('SELECT DISTINCT agent_id FROM routine_runs').map((x) => x.agent_id));
      for (const id of affected) this.#emit(id);
    }
  }

  start(): number {
    const all = this.list().filter((r) => r.enabled);
    for (const r of all) this.#schedule(r);
    return all.length;
  }

  stop(): void {
    for (const j of this.jobs.values()) j.stop();
    this.jobs.clear();
  }

  #schedule(r: Routine) {
    this.jobs.get(r.id)?.stop();
    this.jobs.delete(r.id);
    if (!r.enabled) return;
    try {
      const job = new Cron(r.cron, { name: r.id, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }, () => void this.#trigger(r, false));
      this.jobs.set(r.id, job);
    } catch (e) {
      this.#markResult(r, 'failed', `无法排程：${(e as Error).message}`);
    }
    this.#emit(r.agentId);
  }

  #withNext(r: Routine): Routine {
    return { ...r, nextRunAt: this.jobs.get(r.id)?.nextRun()?.toISOString() };
  }

  async #trigger(r: Routine, manual: boolean) {
    const at = now();
    const runId = newId('run');
    this.#tables();
    this.db.run(
      'INSERT INTO routine_runs (id, routine_id, agent_id, scheduled_for, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      runId, r.id, r.agentId, at, 'queued', at, at,
    );
    try {
      const deliveryIds = await this.fire(r, runId);
      for (const id of deliveryIds) this.pending.set(id, runId);
      this.#markResult(r, 'queued');
    } catch (e) {
      this.db.run('UPDATE routine_runs SET status = ?, error = ?, updated_at = ? WHERE id = ?', 'failed', (e as Error).message, now(), runId);
      this.#markResult(r, 'failed', (e as Error).message);
    }
    this.#emit(r.agentId);
    if (!manual) this.db.dispatch('routine', r.id, 'routine-fired', { at, runId });
  }

  #markResult(r: Routine, status: 'queued' | 'failed', error?: string) {
    const updated: Routine = { ...r, lastRunAt: now(), lastStatus: status, lastError: error, nextRunAt: this.jobs.get(r.id)?.nextRun()?.toISOString() };
    this.db.transact(() => {
      this.db.run('UPDATE routines SET json = ? WHERE id = ?', JSON.stringify(updated), r.id);
    });
  }

  #emit(agentId: string) {
    this.onChange(agentId, this.list(agentId));
  }
}

function toRun(r: RunRow): RoutineRun {
  const status: RoutineRun['status'] =
    r.status === 'succeeded' || r.status === 'failed' || r.status === 'interrupted' || r.status === 'queued' || r.status === 'running' || r.status === 'scheduled'
      ? (r.status as RoutineRun['status'])
      : 'queued';
  return {
    id: r.id,
    routineId: r.routine_id,
    agentId: r.agent_id,
    scheduledFor: r.scheduled_for,
    status,
    summary: r.summary ?? undefined,
    error: r.error ?? undefined,
  };
}

function clip(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > SUMMARY_MAX ? `${t.slice(0, SUMMARY_MAX)}…` : t;
}