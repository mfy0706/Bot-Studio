// 建助手弹窗的选择回传：老板选了接口/模型，要能准确交给等待方
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Attention } from './attention.js';

const base = { agentId: 'a1', turnId: 't1', kind: 'command' as const, reason: '新建助手「策划」', ownerOnly: false };

test('同意时把选中的接口/模型回传', async () => {
  const a = new Attention();
  let got: { profile: string; model: string } | null = null;
  const p = a.requestApproval({ ...base }, (v) => { got = v; });
  const item = a.list('a1')[0];
  a.respond(item.requestId, { decision: 'accept', setup: { profile: 'p-zhipu', model: 'glm-4.7-flash' } }, { owner: true });
  assert.equal(await p, 'accept');
  assert.deepEqual(got, { profile: 'p-zhipu', model: 'glm-4.7-flash' });
});

test('拒绝时不回传，也不建人', async () => {
  const a = new Attention();
  let called = false;
  const p = a.requestApproval({ ...base }, () => { called = true; });
  const item = a.list('a1')[0];
  a.respond(item.requestId, { decision: 'decline', setup: { profile: 'x', model: 'y' } }, { owner: true });
  assert.equal(await p, 'decline');
  assert.equal(called, false);
});

test('新建接口时把地址和密钥一起带回来', async () => {
  const a = new Attention();
  let got: { profile: string; newBaseUrl?: string; newApiKey?: string } | null = null;
  const p = a.requestApproval({ ...base }, (v) => { got = v; });
  const item = a.list('a1')[0];
  a.respond(
    item.requestId,
    { decision: 'accept', setup: { profile: '__new__', model: 'glm-4.7-flash', newBaseUrl: 'https://open.bigmodel.cn/api/paas/v4', newApiKey: 'sk-test' } },
    { owner: true },
  );
  assert.equal(await p, 'accept');
  assert.equal(got!.profile, '__new__');
  assert.equal(got!.newBaseUrl, 'https://open.bigmodel.cn/api/paas/v4');
  assert.equal(got!.newApiKey, 'sk-test');
});