// 知识库：每个助手独立、同名覆盖、关键词检索、删除。不碰网络。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KnowledgeBase } from './knowledgeBase.js';

function mk(): { kb: KnowledgeBase; a: string; b: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-kb-'));
  const a = path.join(root, 'agent-a');
  const b = path.join(root, 'agent-b');
  fs.mkdirSync(a, { recursive: true });
  fs.mkdirSync(b, { recursive: true });
  return { kb: new KnowledgeBase((ws) => KnowledgeBase.defaultFile(ws)), a, b };
}

test('写入与读取：内容进得去、出得来', () => {
  const { kb, a } = mk();
  kb.write(a, { title: '客户 A 的验收口径', body: '以截图为证，不看口头承诺。', tags: '验收,客户A' });
  const list = kb.list(a);
  assert.equal(list.length, 1);
  assert.equal(list[0].title, '客户 A 的验收口径');
  assert.deepEqual(list[0].tags, ['验收', '客户A']);
});

test('同名覆盖，不会记十遍', () => {
  const { kb, a } = mk();
  kb.write(a, { title: '部署流程', body: '第一版' });
  kb.write(a, { title: '部署流程', body: '第二版' });
  const list = kb.list(a);
  assert.equal(list.length, 1);
  assert.equal(list[0].body, '第二版');
});

test('每个助手互相看不到', () => {
  const { kb, a, b } = mk();
  kb.write(a, { title: 'A 的秘密', body: '只有 A 知道' });
  assert.equal(kb.list(a).length, 1);
  assert.equal(kb.list(b).length, 0);
});

test('检索：标题命中优先，正文也能搜到', () => {
  const { kb, a } = mk();
  kb.write(a, { title: '退款规则', body: '7 天内可退，需保留原包装。' });
  kb.write(a, { title: '发货时效', body: '一般 48 小时，节假日顺延。' });
  const r1 = kb.search(a, '退款');
  assert.equal(r1.length, 1);
  assert.equal(r1[0].title, '退款规则');
  const r2 = kb.search(a, '节假日');
  assert.equal(r2.length, 1);
  assert.equal(r2[0].title, '发货时效');
  assert.ok(r2[0].score > 0);
});

test('检索会累计命中次数（用于判断哪些条目过时）', () => {
  const { kb, a } = mk();
  kb.write(a, { title: '常用命令', body: 'npm run build' });
  kb.search(a, '命令');
  kb.search(a, '命令');
  const list = kb.list(a);
  assert.equal(list[0].hits, 2);
  assert.ok(list[0].lastHitAt);
});

test('删除', () => {
  const { kb, a } = mk();
  const e = kb.write(a, { title: '临时', body: 'x' });
  assert.equal(kb.remove(a, e.id), true);
  assert.equal(kb.list(a).length, 0);
  assert.equal(kb.remove(a, '不存在'), false);
});

test('老数据迁移：工作区根的 knowledge.json 搬进 .botstudio/，老文件删掉', () => {
  const { kb, a } = mk();
  // 造一份旧版数据：裸的 knowledge.json 在工作区根
  fs.writeFileSync(
    path.join(a, 'knowledge.json'),
    JSON.stringify([{ id: 'kb-old1', title: '旧版条目', body: '旧内容', tags: ['旧'], createdAt: '2026-01-01', updatedAt: '2026-01-01', hits: 0 }]),
    'utf8',
  );
  const list = kb.list(a);
  assert.equal(list.length, 1);
  assert.equal(list[0].title, '旧版条目');
  // 新位置有了，老文件没了
  assert.ok(fs.existsSync(path.join(a, '.botstudio', 'knowledge.json')));
  assert.equal(fs.existsSync(path.join(a, 'knowledge.json')), false);
  // 之后再写不会出现两份数据
  kb.write(a, { title: '新条目', body: '新内容' });
  assert.equal(kb.list(a).length, 2);
});