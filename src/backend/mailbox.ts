// 邮箱：消息 + 投递。一条消息可同时发给多个 agent，每个收件人一条投递（delivery）。
// 队列语义：每个 agent 一条 FIFO；状态 queued → starting → running → completed | failed | interrupted | cancelled。
// 崩溃安全：消息与投递行先落库再派发；回合终态与投递终态同一事务写入；幂等键防止重发。
import { createHash } from 'node:crypto';
import type { AttachmentMeta, AuthorKind, Delivery, DeliveryStatus, Message } from '../shared/types.js';
import { newId, now } from '../shared/utils.js';
import type { Db } from './db.js';

export interface Sender {
  kind: AuthorKind;
  agentId?: string;
}

export interface EnqueueInput {
  sender: Sender;
  recipientAgentIds: string[];
  text: string;
  /** 绑定到哪个线程（对话）；不填则运行时用该 agent 的默认线程 */
  threadId?: string;
  /** 发送方的幂等键（同一个发送方 + 同一个键 24 小时内只入队一次） */
  clientMessageId?: string;
  expectsReply?: boolean;
  replyToMessageId?: string;
  attachments?: AttachmentMeta[];
  /** high = 插到队首（紧急指令），默认排队尾 */
  priority?: 'high';
  /** 老板插队发的（不触发上下文压缩，见 runtime #run） */
  front?: boolean;
}

export interface Receipt {
  messageId: string;
  deliveries: Array<{ id: string; recipientAgentId: string; status: DeliveryStatus; position: number | null }>;
}

export const TERMINAL: ReadonlySet<DeliveryStatus> = new Set(['completed', 'failed', 'interrupted', 'cancelled']);

/** 库里的原始行（下划线字段） */
interface RawDelivery {
  id: string;
  agent_id: string;
  message_id: string;
  status: DeliveryStatus;
  position: number | null;
  turn_id: string | null;
  error: string | null;
  answer: string | null;
  created_at: string;
  updated_at: string;
}

const toDelivery = (r: RawDelivery): Delivery => ({
  id: r.id,
  agentId: r.agent_id,
  messageId: r.message_id,
  status: r.status,
  position: r.position,
  turnId: r.turn_id ?? undefined,
  error: r.error ?? undefined,
  answer: r.answer,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class MailboxStore {
  constructor(private readonly db: Db, private readonly onChange: (agentId: string) => void = () => {}) {}

  #changed(agentId: string) {
    this.onChange(agentId);
  }

  enqueue(input: EnqueueInput): Receipt {
    if (!input.recipientAgentIds.length) throw new Error('至少要有一个收件人');
    // 兜底：正文缺失时 String(undefined) 会变成字面 "undefined" 发进对方队列，
    // 对方只能看到一条 "undefined" 并浪费一轮去猜，这里直接拒收。
    const body = typeof input.text === 'string' ? input.text.trim() : '';
    if (!body || /^(undefined|null)$/i.test(body)) throw new Error('消息正文为空（text 缺失或为 undefined），拒绝入队');
    const at = now();
    const receipt: Receipt = { messageId: '', deliveries: [] };
    this.db.transact(() => {
      for (const agentId of input.recipientAgentIds) {
        const key = input.clientMessageId
          ? createHash('sha256').update(`${input.sender.kind}:${input.sender.agentId ?? ''}:${agentId}:${input.clientMessageId}`).digest('hex')
          : null;
        if (key) {
          const hit = this.db.get<{ receipt: string }>('SELECT receipt FROM idempotency WHERE key = ?', key);
          if (hit) {
            const prev = JSON.parse(hit.receipt) as Receipt;
            receipt.messageId = prev.messageId;
            receipt.deliveries.push(...prev.deliveries.filter((d) => d.recipientAgentId === agentId));
            continue;
          }
        }
        const messageId = newId('msg');
        const message: Message = {
          id: messageId,
          agentId,
          threadId: input.threadId,
          author: input.sender.kind,
          senderAgentId: input.sender.agentId,
          text: input.text,
          at,
          replyToMessageId: input.replyToMessageId,
          clientMessageId: input.clientMessageId,
          expectsReply: input.expectsReply,
          attachments: input.attachments,
          front: input.front,
        };
        const pos = input.priority === 'high'
          // 插到队首：取当前排队中最小 position 再减一，保证排在最前
          ? (this.db.get<{ p: number }>("SELECT COALESCE(MIN(position), 1) AS p FROM deliveries WHERE agent_id = ? AND status = 'queued'", agentId)?.p ?? 1) - 1
          : (this.db.get<{ p: number }>('SELECT COALESCE(MAX(position), 0) AS p FROM deliveries WHERE agent_id = ?', agentId)?.p ?? 0) + 1;
        const deliveryId = newId('dlv');
        this.db.run(
          `INSERT INTO messages (id, thread_id, agent_id, author_kind, sender_agent_id, text, at, reply_to, client_message_id, expects_reply, json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          message.id,
          message.threadId ?? null,
          agentId,
          message.author,
          message.senderAgentId ?? null,
          message.text,
          at,
          message.replyToMessageId ?? null,
          message.clientMessageId ?? null,
          message.expectsReply ? 1 : 0,
          JSON.stringify(message),
        );
        this.db.run(
          `INSERT INTO deliveries (id, agent_id, message_id, status, position, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?, ?)`,
          deliveryId,
          agentId,
          messageId,
          pos,
          at,
          at,
        );
        const one: Receipt = { messageId, deliveries: [{ id: deliveryId, recipientAgentId: agentId, status: 'queued', position: pos }] };
        if (key) this.db.run('INSERT INTO idempotency (key, receipt, created_at) VALUES (?, ?, ?)', key, JSON.stringify(one), at);
        this.db.dispatch('agent', agentId, 'message-enqueued', { messageId, deliveryId, position: pos, sender: input.sender });
        receipt.messageId ||= messageId;
        receipt.deliveries.push(one.deliveries[0]);
      }
      for (const agentId of input.recipientAgentIds) this.#changed(agentId);
    });
    return receipt;
  }

  isPaused(agentId: string): boolean {
    return this.db.get<{ paused: number }>('SELECT paused FROM queue_state WHERE agent_id = ?', agentId)?.paused === 1;
  }

  setPaused(agentId: string, paused: boolean) {
    this.db.transact(() => {
      this.db.run(
        'INSERT INTO queue_state (agent_id, paused) VALUES (?, ?) ON CONFLICT(agent_id) DO UPDATE SET paused = excluded.paused',
        agentId,
        paused ? 1 : 0,
      );
      this.db.dispatch('agent', agentId, paused ? 'queue-paused' : 'queue-resumed', {});
    });
    this.#changed(agentId);
  }

  nextQueued(agentId: string): Delivery | undefined {
    const r = this.db.get<RawDelivery>(
      `SELECT * FROM deliveries WHERE agent_id = ? AND status = 'queued' ORDER BY position LIMIT 1`,
      agentId,
    );
    return r ? toDelivery(r) : undefined;
  }

  listDeliveries(agentId: string, statuses?: DeliveryStatus[]): Delivery[] {
    const rows = !statuses
      ? this.db.all<RawDelivery>('SELECT * FROM deliveries WHERE agent_id = ? ORDER BY position', agentId)
      : (() => {
          const placeholders = statuses.map(() => '?').join(',');
          return this.db.all<RawDelivery>(
            `SELECT * FROM deliveries WHERE agent_id = ? AND status IN (${placeholders}) ORDER BY position`,
            agentId,
            ...statuses,
          );
        })();
    return rows.map(toDelivery);
  }

  activeDelivery(agentId: string): Delivery | undefined {
    return this.listDeliveries(agentId, ['starting', 'running'])[0];
  }

  getDelivery(agentId: string, deliveryId: string): Delivery | undefined {
    const r = this.db.get<RawDelivery>('SELECT * FROM deliveries WHERE id = ? AND agent_id = ?', deliveryId, agentId);
    return r ? toDelivery(r) : undefined;
  }

  getMessage(messageId: string): Message | undefined {
    const r = this.db.get<{ json: string }>('SELECT json FROM messages WHERE id = ?', messageId);
    return r ? (JSON.parse(r.json) as Message) : undefined;
  }

  listMessages(agentId: string, limit = 200, threadId?: string): Message[] {
    const rows = threadId
      ? this.db.all<{ json: string }>('SELECT json FROM messages WHERE agent_id = ? AND thread_id = ? ORDER BY at DESC, id DESC LIMIT ?', agentId, threadId, limit)
      : this.db.all<{ json: string }>('SELECT json FROM messages WHERE agent_id = ? ORDER BY at DESC, id DESC LIMIT ?', agentId, limit);
    return rows.reverse().map((r) => JSON.parse(r.json) as Message);
  }

  setMessageThread(messageId: string, threadId: string) {
    this.db.run('UPDATE messages SET thread_id = ? WHERE id = ?', threadId, messageId);
  }

  /** 查某个助手说过的话（按关键词，倒序取最近 N 条）：队友交接单被截断时用它补全文 */
  searchAgentMessages(agentId: string, keyword = '', limit = 5): Message[] {
    const cap = Math.max(1, Math.min(20, limit));
    const kw = keyword.trim();
    const rows = kw
      ? this.db.all<{ json: string }>(
          "SELECT json FROM messages WHERE agent_id = ? AND author_kind = 'agent' AND text LIKE ? ORDER BY at DESC, id DESC LIMIT ?",
          agentId,
          `%${kw}%`,
          cap,
        )
      : this.db.all<{ json: string }>("SELECT json FROM messages WHERE agent_id = ? AND author_kind = 'agent' ORDER BY at DESC, id DESC LIMIT ?", agentId, cap);
    return rows.map((r) => JSON.parse(r.json) as Message);
  }

  /** 助手之间的沟通记录（发送者是某个助手，不是老板/系统/自动化），按时间倒序。
   *  给 agentIds 时只取这些助手之间的（收或发在名单里），用于任务页按任务看沟通记录。 */
  listTeamMessages(limit = 500, agentIds?: string[]): Message[] {
    const cap = Math.max(1, Math.min(2_000, limit));
    const ids = (agentIds ?? []).filter((x) => typeof x === 'string' && x);
    if (ids.length === 0) {
      const rows = this.db.all<{ json: string }>(
        "SELECT json FROM messages WHERE author_kind = 'agent' AND sender_agent_id IS NOT NULL ORDER BY at DESC, id DESC LIMIT ?",
        cap,
      );
      return rows.map((r) => JSON.parse(r.json) as Message);
    }
    const holes = ids.map(() => '?').join(',');
    const rows = this.db.all<{ json: string }>(
      `SELECT json FROM messages WHERE author_kind = 'agent' AND sender_agent_id IS NOT NULL
       AND (agent_id IN (${holes}) OR sender_agent_id IN (${holes}))
       ORDER BY at DESC, id DESC LIMIT ?`,
      ...ids,
      ...ids,
      cap,
    );
    return rows.map((r) => JSON.parse(r.json) as Message);
  }

  /** 记录一条不进队列的消息（agent 的回答、系统提示、老板的直接留言） */
  recordMessage(m: { id?: string; agentId: string; threadId?: string; author: AuthorKind; senderAgentId?: string; text: string; replyToMessageId?: string }): Message {
    const message: Message = {
      id: m.id ?? newId('msg'),
      agentId: m.agentId,
      threadId: m.threadId,
      author: m.author,
      senderAgentId: m.senderAgentId,
      text: m.text,
      at: now(),
      replyToMessageId: m.replyToMessageId,
    };
    this.db.transact(() => {
      this.db.run(
        `INSERT INTO messages (id, thread_id, agent_id, author_kind, sender_agent_id, text, at, reply_to, client_message_id, expects_reply, json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?)`,
        message.id, message.threadId ?? null, message.agentId, message.author, message.senderAgentId ?? null, message.text, message.at, message.replyToMessageId ?? null, JSON.stringify(message),
      );
      this.db.dispatch('agent', message.agentId, 'message-recorded', { messageId: message.id, author: message.author });
    });
    return message;
  }

  setStatus(deliveryId: string, status: DeliveryStatus, extra: { turnId?: string; error?: string; answer?: string } = {}): void {
    const raw = this.db.get<RawDelivery>('SELECT * FROM deliveries WHERE id = ?', deliveryId);
    if (!raw) throw new Error(`找不到投递 ${deliveryId}`);
    const terminalNow = TERMINAL.has(status);
    this.db.transact(() => {
      this.db.run(
        `UPDATE deliveries SET status = ?, turn_id = COALESCE(?, turn_id), error = ?, answer = ?, updated_at = ?, position = CASE WHEN ? THEN NULL ELSE position END WHERE id = ?`,
        status,
        extra.turnId ?? null,
        extra.error ?? null,
        extra.answer ?? null,
        now(),
        terminalNow ? 1 : 0,
        deliveryId,
      );
      this.db.dispatch('agent', raw.agent_id, 'delivery-status', { deliveryId, status, ...extra });
    });
    this.#changed(raw.agent_id);
  }

  // 只能取消还在排队的；运行中的要发中断。
  cancelQueued(agentId: string, deliveryId: string): boolean {
    const d = this.getDelivery(agentId, deliveryId);
    if (!d || d.status !== 'queued') return false;
    this.setStatus(deliveryId, 'cancelled');
    return true;
  }

  /** 全停/单停：取走并取消这个助手所有排队消息。返回快照（谁发的、说了什么），供停摆清单与「未执行」提示。 */
  takeQueuedSnapshot(agentId: string): Array<{ deliveryId: string; senderKind: string; senderAgentId?: string; text: string }> {
    const queued = this.listDeliveries(agentId, ['queued']);
    const out: Array<{ deliveryId: string; senderKind: string; senderAgentId?: string; text: string }> = [];
    for (const d of queued) {
      const m = this.getMessage(d.messageId);
      out.push({ deliveryId: d.id, senderKind: m?.author ?? 'user', senderAgentId: m?.senderAgentId, text: m?.text ?? '' });
      this.setStatus(d.id, 'cancelled');
    }
    if (out.length) this.#changed(agentId);
    return out;
  }

  reorder(agentId: string, orderedIds: string[]) {
    this.db.transact(() => {
      orderedIds.forEach((id, i) => this.db.run('UPDATE deliveries SET position = ? WHERE id = ? AND agent_id = ? AND status = ?', i + 1, id, agentId, 'queued'));
      this.db.dispatch('agent', agentId, 'queue-reordered', { orderedIds });
    });
    this.#changed(agentId);
  }

  // 崩溃恢复：进程里没有活跃回合、但库里还是 starting/running 的投递，结算为 interrupted。
  // 台账补漏：turns 表遗留的 running 行也要一并标中断——0.3.28 前只清投递不清回合，
  // 老板库里攒了一堆"永远 running"的僵尸回合（D:\mybot\BotStudio-data 实锤）。
  recoverInterrupted(liveDeliveryIds: Set<string>): { deliveries: number; turns: number } {
    const rows = this.db.all<{ id: string; agent_id: string }>(`SELECT id, agent_id FROM deliveries WHERE status IN ('starting','running')`);
    let deliveries = 0;
    for (const d of rows) {
      if (liveDeliveryIds.has(d.id)) continue;
      this.setStatus(d.id, 'interrupted', { error: '应用重启时这一轮被打断' });
      deliveries += 1;
    }
    const turns = this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM turns WHERE status IN ('running','starting')")?.n ?? 0;
    if (turns > 0) {
      this.db.transact(() => {
        this.db.run(
          `UPDATE turns SET status = 'interrupted', ended_at = COALESCE(ended_at, ?), error = COALESCE(error, ?) WHERE status IN ('running','starting')`,
          now(),
          '应用重启，遗留回合自动标记为中断',
        );
      });
    }
    return { deliveries, turns };
  }

  forgetOldIdempotency(hours = 24) {
    const cutoff = new Date(Date.now() - hours * 3600_000).toISOString();
    this.db.run('DELETE FROM idempotency WHERE created_at < ?', cutoff);
  }
}
