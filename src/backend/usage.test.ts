// 用量统计的单元测试：落库去重、按助手/模型/天聚合、额度推算（余额查询不联网，主机名不认识就直接说查不到）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, type Db } from './db.js';
import { SettingsStore } from './settings.js';
import { recordUsage, UsageStore } from './usage.js';

function tmpDb(): { db: Db; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-usage-'));
  return { db: openDb(dir), dir };
}

test('0 token 不落库；同一 id 覆盖不重复计数', () => {
  const { db } = tmpDb();
  recordUsage(db, { id: 'u0', agentId: 'a1', agentName: '甲', provider: 'direct', inputTokens: 0, outputTokens: 0 });
  assert.equal(db.all('SELECT * FROM usage_events').length, 0, '没花 token 不该产生记录');
  recordUsage(db, { id: 'u1', agentId: 'a1', agentName: '甲', provider: 'direct', model: 'm', inputTokens: 10, outputTokens: 5 });
  recordUsage(db, { id: 'u1', agentId: 'a1', agentName: '甲', provider: 'direct', model: 'm', inputTokens: 12, outputTokens: 6 });
  const rows = db.all<{ input_tokens: number; output_tokens: number }>('SELECT input_tokens, output_tokens FROM usage_events');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].input_tokens, 12);
  assert.equal(rows[0].output_tokens, 6);
});

test('总览：总量/今天/本月/按助手/按模型/按天都对得上', () => {
  const { db } = tmpDb();
  recordUsage(db, { id: 'u1', agentId: 'a1', agentName: '甲', provider: 'direct', model: 'm1', inputTokens: 100, outputTokens: 20 });
  recordUsage(db, { id: 'u2', agentId: 'a1', agentName: '甲', provider: 'direct', model: 'm1', inputTokens: 50, outputTokens: 10 });
  recordUsage(db, { id: 'u3', agentId: 'a2', agentName: '乙', provider: 'direct', model: 'm2', inputTokens: 30, outputTokens: 5 });
  // 造一条 10 天前的：不该进今天/本月
  const old = new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString();
  db.run(
    `INSERT INTO usage_events (id, at, agent_id, agent_name, provider, model, profile_id, thread_id, source, input_tokens, output_tokens)
     VALUES ('u4', ?, 'a1', '甲', 'direct', 'm1', 'p1', '', 'turn', 1000, 200)`,
    old,
  );

  const settings = new SettingsStore(db);
  const store = new UsageStore(db, () => settings.get(), (patch) => settings.set(patch));
  const ov = store.overview(14);
  assert.equal(ov.total.inputTokens, 1180);
  assert.equal(ov.total.outputTokens, 235);
  assert.equal(ov.total.turns, 4);
  assert.equal(ov.today.inputTokens, 180);
  assert.equal(ov.today.turns, 3);
  assert.equal(ov.byAgent.length, 2);
  assert.equal(ov.byAgent[0].agentId, 'a1');
  assert.equal(ov.byAgent[0].inputTokens, 1150);
  assert.equal(ov.byAgent[0].agentName, '甲');
  assert.equal(ov.byModel.length, 2);
  assert.equal(ov.byModel[0].model, 'm1');
  assert.ok(ov.byDay.length >= 2, '今天的和 10 天前的都要出现在按天里');
  assert.ok(ov.byDay[ov.byDay.length - 1].inputTokens >= 180, '按天按时间升序，最后一天是今天');
  assert.ok(ov.reportingProviders.includes('direct'));
});

test('按额度推算剩余：查不到官方余额时用「填的总额度 - 本机已用」', async () => {
  const { db } = tmpDb();
  const settings = new SettingsStore(db);
  settings.set({
    directProfiles: [{ id: 'p1', name: '测试接口', baseUrl: 'https://unknown-host.example/v1', apiKey: 'k', model: 'm1' }],
    activeDirectProfile: 'p1',
  });
  const store = new UsageStore(db, () => settings.get(), (patch) => settings.set(patch));
  recordUsage(db, { id: 'u1', agentId: 'a1', agentName: '甲', provider: 'direct', model: 'm1', profileId: 'p1', inputTokens: 200, outputTokens: 50 });

  const before = await store.balances();
  assert.equal(before.length, 1);
  assert.equal(before[0].kind, 'none', '没填额度又查不到官方余额：如实说查不到');
  assert.equal(before[0].usedTokens, 250);
  assert.match(before[0].note ?? '', /查不到|没有公开/);

  store.setQuota('p1', 10_000);
  const after = await store.balances();
  assert.equal(after[0].kind, 'manual');
  assert.equal(after[0].limitTokens, 10_000);
  assert.equal(after[0].usedTokens, 250);
  assert.equal(settings.get().usageQuotas.p1, 10_000);

  store.setQuota('p1', 0);
  assert.equal(settings.get().usageQuotas.p1, undefined, '填 0 等于清掉额度');
});
