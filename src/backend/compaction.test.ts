// 压缩逻辑的单元测试：不依赖模型（没配 key 走规则式要点），验证"该压才压、不重复压、增量合并"。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, type Db } from './db.js';
import { maybeCompact, readSummary } from './compaction.js';
import { DEFAULT_SETTINGS } from '../shared/types.js';

function tmpDb(): { db: Db; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-compact-'));
  const db = openDb(dir);
  const at = new Date().toISOString();
  db.run(
    `INSERT INTO agents (id, name, sort_order, updated_at, json) VALUES ('a1','测试',0,?,?)`,
    at,
    JSON.stringify({ id: 'a1', name: '测试', provider: 'direct', model: 'm', access: 'ask', workspacePath: dir, createdAt: at }),
  );
  db.run(`INSERT INTO threads (id, agent_id, title, created_at) VALUES ('t1','a1','主对话',?)`, new Date().toISOString());
  return { db, dir };
}

function addMessages(db: Db, n: number, prefix: string) {
  for (let i = 0; i < n; i += 1) {
    const at = new Date(Date.now() + i).toISOString();
    const text = `${prefix} 第 ${i} 条：这是一段用于测试压缩的对话内容，里面有结论和数字 ${i}。`;
    db.run(
      `INSERT INTO messages (id, agent_id, thread_id, author_kind, text, at, json) VALUES (?, 'a1', 't1', ?, ?, ?, ?)`,
      `${prefix}-${i}`,
      i % 2 === 0 ? 'user' : 'agent',
      text,
      at,
      JSON.stringify({ id: `${prefix}-${i}`, agentId: 'a1', threadId: 't1', author: i % 2 === 0 ? 'user' : 'agent', text, at }),
    );
  }
}

test('消息不够多时不压缩', async () => {
  const { db } = tmpDb();
  addMessages(db, 10, 'short');
  const r = await maybeCompact({ db, threadId: 't1', agentName: '测试', settings: DEFAULT_SETTINGS });
  assert.equal(r, null);
});

test('超过阈值时压缩，保留最近若干条', async () => {
  const { db } = tmpDb();
  addMessages(db, 40, 'long');
  const r = await maybeCompact({ db, threadId: 't1', agentName: '测试', settings: DEFAULT_SETTINGS });
  assert.ok(r, '应该发生压缩');
  assert.ok((r?.dropped ?? 0) > 0, '应有被压掉的条数');
  assert.ok((r?.summary ?? '').includes('第 0 条'), '摘要里应包含早期内容');
  assert.equal(r?.usedModel, false, '没配密钥时应走规则式');
  const stored = readSummary(db, 't1');
  assert.ok(stored && stored.dropped > 0);
});

test('同一批内容不会重复压缩', async () => {
  const { db } = tmpDb();
  addMessages(db, 40, 'once');
  const first = await maybeCompact({ db, threadId: 't1', agentName: '测试', settings: DEFAULT_SETTINGS });
  assert.ok(first);
  const second = await maybeCompact({ db, threadId: 't1', agentName: '测试', settings: DEFAULT_SETTINGS });
  assert.equal(second, null, '没有新消息时不应重复压');
});

test('新增很多消息后做增量压缩，旧要点保留', async () => {
  const { db } = tmpDb();
  addMessages(db, 40, 'first');
  const a = await maybeCompact({ db, threadId: 't1', agentName: '测试', settings: DEFAULT_SETTINGS });
  assert.ok(a);
  addMessages(db, 30, 'second');
  const b = await maybeCompact({ db, threadId: 't1', agentName: '测试', settings: DEFAULT_SETTINGS });
  assert.ok(b, '新增够多后应再次压缩');
  const stored = readSummary(db, 't1');
  assert.ok(stored?.summary.includes('第 0 条'), '旧要点应保留');
  assert.ok(stored?.summary.includes('second'), '新要点应合并进来');
});