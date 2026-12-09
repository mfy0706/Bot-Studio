// 派活：主助手派给某个助手的"要什么 + 验收标准"，一条一条单独记状态。
// 状态不靠模型自己写：assign 建 todo，runtime 开跑这条投递时置 doing，跑完置 review，
// 主助手 review_task 才置 accepted / rejected。这样"谁手上还有什么"是事实，不是印象。
import type { Assignment, AssignmentStatus } from '../shared/types.js';
import { newId, now } from '../shared/utils.js';
import type { Db } from './db.js';

interface RawAssignment {
  id: string;
  task_id: string | null;
  assigner_id: string;
  assignee_id: string;
  title: string;
  spec: string;
  status: AssignmentStatus;
  delivery_id: string | null;
  evidence: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
}

const toAssignment = (r: RawAssignment): Assignment => ({
  id: r.id,
  taskId: r.task_id ?? undefined,
  assignerId: r.assigner_id,
  assigneeId: r.assignee_id,
  title: r.title,
  spec: r.spec,
  status: r.status,
  deliveryId: r.delivery_id ?? undefined,
  evidence: r.evidence ?? undefined,
  note: r.note ?? undefined,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** 还没结束的状态（todo 待做 / doing 在做 / selfcheck 自检中 / review 待验收） */
export const OPEN_STATUS: ReadonlySet<AssignmentStatus> = new Set(['todo', 'doing', 'selfcheck', 'review']);

export interface CreateAssignmentInput {
  taskId?: string;
  assignerId: string;
  assigneeId: string;
  title: string;
  spec: string;
  status?: AssignmentStatus;
  deliveryId?: string;
}

export class AssignmentStore {
  constructor(private readonly db: Db) {}

  create(input: CreateAssignmentInput): Assignment {
    const at = now();
    const id = newId('asg');
    this.db.transact(() => {
      this.db.run(
        `INSERT INTO assignments (id, task_id, assigner_id, assignee_id, title, spec, status, delivery_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.taskId ?? null,
        input.assignerId,
        input.assigneeId,
        input.title.slice(0, 200),
        input.spec,
        input.status ?? 'todo',
        input.deliveryId ?? null,
        at,
        at,
      );
      this.db.dispatch('assignment', id, 'assignment-created', { assignerId: input.assignerId, assigneeId: input.assigneeId, title: input.title });
    });
    return this.get(id)!;
  }

  get(id: string): Assignment | undefined {
    const r = this.db.get<RawAssignment>('SELECT * FROM assignments WHERE id = ?', id);
    return r ? toAssignment(r) : undefined;
  }

  /** 按 ID 或 ID 尾号找（模型经常把 asg-xxxxx 简化成 xxxxx） */
  resolve(idOrTail: string): Assignment | undefined {
    const key = idOrTail.trim();
    if (!key) return undefined;
    const exact = this.get(key);
    if (exact) return exact;
    const r = this.db.get<RawAssignment>('SELECT * FROM assignments WHERE id LIKE ? ORDER BY updated_at DESC LIMIT 1', `%${key}`);
    return r ? toAssignment(r) : undefined;
  }

  byDelivery(deliveryId: string): Assignment | undefined {
    const r = this.db.get<RawAssignment>('SELECT * FROM assignments WHERE delivery_id = ?', deliveryId);
    return r ? toAssignment(r) : undefined;
  }

  listByAssignee(assigneeId: string, onlyOpen = false): Assignment[] {
    const rows = this.db.all<RawAssignment>('SELECT * FROM assignments WHERE assignee_id = ? ORDER BY created_at', assigneeId);
    return rows.map(toAssignment).filter((a) => !onlyOpen || OPEN_STATUS.has(a.status));
  }

  /** 最近一批派活（给界面/主管看）：可按人过滤 */
  list(assigneeIds?: string[], limit = 200): Assignment[] {
    const ids = (assigneeIds ?? []).filter((x) => x);
    const cap = Math.max(1, Math.min(1_000, limit));
    if (!ids.length) {
      return this.db.all<RawAssignment>('SELECT * FROM assignments ORDER BY updated_at DESC LIMIT ?', cap).map(toAssignment);
    }
    const holes = ids.map(() => '?').join(',');
    return this.db
      .all<RawAssignment>(`SELECT * FROM assignments WHERE assignee_id IN (${holes}) ORDER BY updated_at DESC LIMIT ?`, ...ids, cap)
      .map(toAssignment);
  }

  /** 每个人手上还有多少：todo / doing / selfcheck / review */
  counts(assigneeId: string): { todo: number; doing: number; selfcheck: number; review: number } {
    const rows = this.db.all<{ status: AssignmentStatus; n: number }>(
      "SELECT status, COUNT(*) AS n FROM assignments WHERE assignee_id = ? AND status IN ('todo','doing','selfcheck','review') GROUP BY status",
      assigneeId,
    );
    const out = { todo: 0, doing: 0, selfcheck: 0, review: 0 };
    for (const r of rows) {
      if (r.status === 'todo') out.todo = Number(r.n);
      if (r.status === 'doing') out.doing = Number(r.n);
      if (r.status === 'selfcheck') out.selfcheck = Number(r.n);
      if (r.status === 'review') out.review = Number(r.n);
    }
    return out;
  }

  /** 某个助手最近一条还没验收的活（review_task 只写 agent 时用） */
  latestInReview(assigneeId: string): Assignment | undefined {
    const r = this.db.get<RawAssignment>(
      "SELECT * FROM assignments WHERE assignee_id = ? AND status = 'review' ORDER BY updated_at DESC LIMIT 1",
      assigneeId,
    );
    return r ? toAssignment(r) : undefined;
  }

  setStatus(id: string, status: AssignmentStatus, extra: { note?: string; evidence?: string; deliveryId?: string } = {}): Assignment | undefined {
    const cur = this.get(id);
    if (!cur) return undefined;
    this.db.transact(() => {
      this.db.run(
        `UPDATE assignments SET status = ?, note = COALESCE(?, note), evidence = COALESCE(?, evidence), delivery_id = COALESCE(?, delivery_id), updated_at = ? WHERE id = ?`,
        status,
        extra.note ?? null,
        extra.evidence ?? null,
        extra.deliveryId ?? null,
        now(),
        id,
      );
      this.db.dispatch('assignment', id, 'assignment-status', { status, ...extra });
    });
    return this.get(id);
  }

  /** 把一条派活挂到新的投递上（打回重做时用），状态回到待做 */
  rebind(id: string, deliveryId: string, note?: string): Assignment | undefined {
    return this.setStatus(id, 'todo', { deliveryId, note });
  }

  /**
   * 本人自检完成并提交：状态转"待验收"。
   * 只允许被派的人提交（谁做的谁自检），主助手这时才能 review_task。
   */
  submitSelfCheck(idOrTail: string, evidence: string): Assignment {
    const a = this.resolve(idOrTail);
    if (!a) throw new Error(`没有这条派活：${idOrTail}`);
    if (!OPEN_STATUS.has(a.status) || a.status === 'review') {
      throw new Error(`《${a.title}》现在是「${a.status}」，不需要提交自检`);
    }
    const done = this.setStatus(a.id, 'review', {
      evidence: evidence.trim().slice(0, 2_000) || '本人已自检，等主助手验收',
    });
    return done ?? a;
  }

  // ===== runtime 钩子：投递状态变了，派活跟着走 =====
  markDeliveryRunning(deliveryId: string): void {
    const a = this.byDelivery(deliveryId);
    if (!a || (a.status !== 'todo' && a.status !== 'review')) return;
    this.setStatus(a.id, 'doing');
  }

  markDeliveryEnded(deliveryId: string, status: 'completed' | 'failed' | 'interrupted' | 'cancelled', note?: string): void {
    const a = this.byDelivery(deliveryId);
    if (!a || !OPEN_STATUS.has(a.status)) return;
    if (status === 'completed') {
      // 跑完只代表"交了"，不等于"可以验收"：先进入本人自检，自检通过才转"待验收"
      this.setStatus(a.id, 'selfcheck', { evidence: note ?? '回合已完成，等本人自检', note: undefined });
      return;
    }
    if (status === 'cancelled') {
      this.setStatus(a.id, 'cancelled', { note: note ?? '这条活被取消' });
      return;
    }
    // 失败/被打断：活还欠着，回到待做，把原因写在备注里
    this.setStatus(a.id, 'todo', { note: note ?? (status === 'interrupted' ? '上一轮被打断，还没交付' : '上一轮失败，还没交付') });
  }
}
