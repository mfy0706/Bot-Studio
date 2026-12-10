// 自动上下文压缩：轮次 + 字数双阈值触发，保留最近若干轮原文，更早的压成要点。
// 原则：
//   1. 有模型就用模型压（质量高）；没有/失败就退回规则式要点（便宜、不跑偏）。
//   2. 压过的部分不再重复压：按"最后一条被覆盖的消息 id"判断增量。
//   3. 摘要只保留可验证的信息（结论、数字、路径、待办），不要寒暄。
import type { Db } from './db.js';
import type { Settings } from '../shared/types.js';
import { authHeaders } from './openaiCompat.js';
import { httpFetch } from './net.js';

export interface CompactInput {
  db: Db;
  threadId: string;
  agentName: string;
  settings: Settings;
  /** 该助手自己的压缩触发线覆盖（agent.compactTriggerChars）。空 = 跟全局设置 */
  agentTriggerChars?: number;
}

export interface CompactResult {
  summary: string;
  dropped: number;
  kept: number;
  usedModel: boolean;
  /** 用模型压缩时花掉的 token（没有就是 0，规则式不花钱） */
  usage?: { inputTokens: number; outputTokens: number };
}

/** 触发：消息条数；保留：最近条数 */
const TRIGGER_MESSAGES = 40;
const KEEP_RECENT = 14;
/** 字数阈值默认值：超过就压，别等条数。实际值读设置 compactTriggerChars（界面可调） */
const TRIGGER_CHARS_DEFAULT = 60_000;
/** 摘要长度上限（喂给下一轮的体积） */
const SUMMARY_MAX = 1_400;

interface MsgRow {
  id: string;
  author: string;
  text: string;
  created_at: string;
}

function rows(db: Db, threadId: string): MsgRow[] {
  return db.all<MsgRow>(
    `SELECT id, author_kind AS author, text, at AS created_at FROM messages
     WHERE thread_id = ? AND author_kind IN ('user','agent','automation')
     ORDER BY at ASC, rowid ASC`,
    threadId,
  );
}

/** 规则式要点：每条取首句，去掉寒暄，拼成清单 */
function ruleSummary(list: MsgRow[]): string {
  const lines: string[] = [];
  for (const m of list) {
    const who = m.author === 'user' ? '用户' : '助手';
    const first = m.text.replace(/\s+/g, ' ').split(/(?<=[。！？.!?])\s*/)[0] ?? m.text;
    const t = first.trim().slice(0, 90);
    if (!t) continue;
    lines.push(`${who}：${t}`);
    if (lines.length >= 40) break;
  }
  return lines.join('\n');
}

/** 让模型压；失败返回 null（交给规则式兜底）。成功时带回本次用量。 */
async function modelSummary(list: MsgRow[], settings: Settings, agentName: string): Promise<{ text: string; usage: { inputTokens: number; outputTokens: number } } | null> {
  if (!settings.directBaseUrl || !settings.directModel) return null;
  const transcript = list
    .map((m) => `${m.author === 'user' ? '用户' : agentName}：${m.text}`)
    .join('\n')
    .slice(0, 12_000);
  try {
    const r = await httpFetch(`${settings.directBaseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaders(settings.directApiKey) },
      body: JSON.stringify({
        model: settings.directModel,
        temperature: 0,
        max_tokens: 800,
        messages: [
          {
            role: 'system',
            content:
              '你是对话压缩器。把对话压成要点，只保留：结论、决定、数字、文件路径、命令、待办与负责人。丢掉寒暄和重复。不要编造原文没有的内容。用中文短句，最多 20 行。',
          },
          { role: 'user', content: transcript },
        ],
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { choices?: Array<{ message?: { content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    const text = j.choices?.[0]?.message?.content?.trim();
    if (!text || text.length <= 20) return null;
    return {
      text,
      usage: { inputTokens: Number(j.usage?.prompt_tokens ?? 0), outputTokens: Number(j.usage?.completion_tokens ?? 0) },
    };
  } catch {
    return null;
  }
}

export async function maybeCompact(input: CompactInput): Promise<CompactResult | null> {
  const all = rows(input.db, input.threadId);
  if (all.length <= KEEP_RECENT + 4) return null;

  const totalChars = all.reduce((n, m) => n + m.text.length, 0);
  const triggerChars = input.agentTriggerChars ?? input.settings.compactTriggerChars ?? TRIGGER_CHARS_DEFAULT;
  if (all.length < TRIGGER_MESSAGES && totalChars < triggerChars) return null;

  const prev = input.db.get<{ upto_message_id: string; summary: string; dropped: number }>(
    'SELECT upto_message_id, summary, dropped FROM thread_summaries WHERE thread_id = ?',
    input.threadId,
  );

  const keep = all.slice(-KEEP_RECENT);
  const cutoffId = keep[0]?.id;
  if (!cutoffId) return null;

  // 已经压到这一条了，不用重复
  if (prev?.upto_message_id === cutoffId) return null;

  let older = all.filter((m) => !keep.some((k) => k.id === m.id));
  // 增量：只处理上次没覆盖到的部分，但摘要要带上旧摘要（否则会丢信息）
  const prevIdx = older.findIndex((m) => m.id === prev?.upto_message_id);
  if (prevIdx >= 0) older = older.slice(prevIdx + 1);
  if (!older.length) return null;

  const byModel = await modelSummary(older, input.settings, input.agentName);
  const fresh = byModel?.text ?? ruleSummary(older);
  const merged = prev?.summary ? `${prev.summary}\n${fresh}` : fresh;
  // 超长时别直接砍尾巴：那会把"最新要点"整段丢掉。保留开头（早期结论）+ 结尾（最新进展），省略中段。
  let summary = merged;
  if (merged.length > SUMMARY_MAX) {
    const half = Math.floor(SUMMARY_MAX / 2) - 12;
    summary = `${merged.slice(0, half)}\n…（中段省略）…\n${merged.slice(merged.length - half)}`;
  }

  input.db.run(
    `INSERT INTO thread_summaries (thread_id, upto_message_id, summary, dropped, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(thread_id) DO UPDATE SET upto_message_id = excluded.upto_message_id,
       summary = excluded.summary, dropped = excluded.dropped, updated_at = excluded.updated_at`,
    input.threadId,
    cutoffId,
    summary,
    (prev?.dropped ?? 0) + older.length,
    new Date().toISOString(),
  );

  return { summary, dropped: older.length, kept: keep.length, usedModel: Boolean(byModel), usage: byModel?.usage };
}

/** 取已存的摘要（构造历史时用） */
export function readSummary(db: Db, threadId: string): { summary: string; dropped: number } | null {
  const r = db.get<{ summary: string; dropped: number }>(
    'SELECT summary, dropped FROM thread_summaries WHERE thread_id = ?',
    threadId,
  );
  return r ? { summary: r.summary, dropped: r.dropped } : null;
}