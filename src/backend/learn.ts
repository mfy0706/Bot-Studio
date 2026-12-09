// 偏好与反馈学习：把老板的纠正/打回原因提炼成「候选规则」，等老板逐条确认后才写进 MEMORY.md。
// 规矩：只提炼、不自动改技能、不自动写记忆——没确认的东西一律不许进长期记忆。
import type { LearnCandidate, LearnCandidateStatus } from '../shared/types.js';
import { newId } from '../shared/utils.js';
import type { Db } from './db.js';

interface Row {
  id: string;
  agent_id: string;
  text: string;
  quote: string;
  source: string;
  source_ref: string;
  status: string;
  created_at: string;
  decided_at: string | null;
}

/** 老板表达「不对/改成」的信号词（只在句首或紧跟在标点后算数，避免正文里出现"不是"被误判） */
const CORRECTIVE = /(^|[。！？!?\n，,；;])\s*(不对|不行|错了|搞错|不是这样|应该是|应该要|改成|换成|不要|别|禁止|以后别|下次别|记住|注意)/;

export interface LearnDeps {
  db: Db;
  log: (s: string) => void;
}

export class LearnStore {
  constructor(private readonly deps: LearnDeps) {}

  /** 这条消息是不是老板在纠偏（够格就回一个候选规则文本，不够格返回空） */
  static fromCorrection(text: string): string | undefined {
    const t = text.trim();
    if (!t || t.length > 2_000) return undefined;
    if (!CORRECTIVE.test(t)) return undefined;
    // 「不」「别」这类单字太容易误伤，要求至少 6 个字才当成一条规矩
    if (t.length < 6) return undefined;
    return t;
  }

  list(agentId?: string, status?: LearnCandidateStatus): LearnCandidate[] {
    const where: string[] = [];
    const params: string[] = [];
    if (agentId) {
      where.push('agent_id = ?');
      params.push(agentId);
    }
    if (status) {
      where.push('status = ?');
      params.push(status);
    }
    const sql = `SELECT * FROM learn_candidates${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC`;
    return this.deps.db.all<Row>(sql, ...params).map(toView);
  }

  /** 提一条候选；同一个人、同一句原文还在待确认的不重复提 */
  add(input: { agentId: string; text: string; quote?: string; source: string; sourceRef?: string }): LearnCandidate | undefined {
    const text = input.text.trim();
    if (!text) return undefined;
    const dup = this.deps.db.get<Row>(
      "SELECT * FROM learn_candidates WHERE agent_id = ? AND text = ? AND status = 'pending'",
      input.agentId,
      text,
    );
    if (dup) return undefined;
    const row: Row = {
      id: newId('learn'),
      agent_id: input.agentId,
      text,
      quote: (input.quote ?? '').slice(0, 4_000),
      source: input.source,
      source_ref: input.sourceRef ?? '',
      status: 'pending',
      created_at: new Date().toISOString(),
      decided_at: null,
    };
    this.deps.db.run(
      'INSERT INTO learn_candidates (id, agent_id, text, quote, source, source_ref, status, created_at, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.id,
      row.agent_id,
      row.text,
      row.quote,
      row.source,
      row.source_ref,
      row.status,
      row.created_at,
      null,
    );
    this.deps.log(`[学习] 新候选规则（${row.source}）：${row.text.slice(0, 60)}`);
    return toView(row);
  }

  /** 采纳：交给调用方写进 MEMORY.md（写入成功后再调 markAccepted） */
  get(id: string): LearnCandidate | undefined {
    const row = this.deps.db.get<Row>('SELECT * FROM learn_candidates WHERE id = ?', id);
    return row ? toView(row) : undefined;
  }

  decide(id: string, status: 'accepted' | 'ignored'): LearnCandidate {
    const row = this.deps.db.get<Row>('SELECT * FROM learn_candidates WHERE id = ?', id);
    if (!row) throw new Error('这条候选规则不存在（可能已被处理）');
    if (row.status !== 'pending') throw new Error('这条候选规则已经处理过了');
    this.deps.db.run('UPDATE learn_candidates SET status = ?, decided_at = ? WHERE id = ?', status, new Date().toISOString(), id);
    return toView({ ...row, status, decided_at: new Date().toISOString() });
  }
}

function toView(r: Row): LearnCandidate {
  return {
    id: r.id,
    agentId: r.agent_id,
    text: r.text,
    quote: r.quote,
    source: r.source,
    sourceRef: r.source_ref,
    status: r.status as LearnCandidateStatus,
    createdAt: r.created_at,
    decidedAt: r.decided_at ?? undefined,
  };
}
