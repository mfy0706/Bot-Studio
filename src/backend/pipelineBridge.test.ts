// 流水线桥接：对着真实的旧 bot（E:\AIxiangmu\bot）只读地验证能加载、能拿到阶段清单与工具状态。不执行任何阶段。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Studio } from './studio.js';

const HERE = path.dirname(fileURLToPath(import.meta.url)); // src/backend
const LEGACY = path.resolve(HERE, '..', '..', '..');

test('流水线桥接：加载旧编排器、阶段清单、工具状态', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-studio-pipe-'));
  const studio = new Studio({ dataDir, legacyBotRoot: LEGACY });
  t.after(async () => {
    await studio.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await studio.start();
  assert.equal(studio.orchestratorError, null, '旧编排器应能加载');
  const v = (await studio.handle('pipeline.status')) as { outcome: string; stages: Array<{ id: string; name: string; status: string }>; error?: string };
  assert.ok(v.stages.length >= 10, `阶段数应 ≥ 10，实际 ${v.stages.length}`);
  assert.ok(!v.error, v.error);
  const tools = (await studio.handle('pipeline.tools')) as { ohmygame?: { installed: boolean }; coder?: { configured: boolean } };
  assert.equal(typeof tools.ohmygame?.installed, 'boolean');
  assert.equal(typeof tools.coder?.configured, 'boolean');
});
