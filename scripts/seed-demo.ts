// 造一份演示数据（临时数据目录用）：两个助手 + 一个任务 + 几条消息。
// 用法：node --import tsx scripts/seed-demo.ts <数据目录>
import fs from 'node:fs';
import path from 'node:path';
import { Studio } from '../src/backend/studio.js';

const dataDir = process.argv[2];
if (!dataDir) {
  console.error('用法：node --import tsx scripts/seed-demo.ts <数据目录>');
  process.exit(2);
}
fs.mkdirSync(dataDir, { recursive: true });

const studio = new Studio({ dataDir, legacyBotRoot: '' });
try {
  await studio.start();
  await studio.handle('settings.set', [{ pluginMarketUrl: process.env.BOT_MARKET_URL ?? '' }]);

  const a = (await studio.handle('agents.create', [{ name: '摘星', title: '项目经理 · 唯一对接口', description: '接想法、拆解、派活、核实', access: 'ask' }])) as { id: string };
  const b = (await studio.handle('agents.create', [{ name: '阿舟', title: '调研员', description: '查资料、做对比', access: 'ask' }])) as { id: string };

  const ch = (await studio.handle('channels.create', [{
    name: '猎鹰计划',
    title: '两个月的第一个小产品',
    description: '调研 + 方案 + 可玩切片',
    instructions: '只做调研和方案，不动生产代码；发布前必须老板拍板。',
    members: [a.id, b.id],
    leadAgentId: a.id,
    folders: [path.resolve('.')],
  }])) as { id: string };

  const now = new Date().toISOString();
  const rows: Array<[string, string, string, string]> = [
    ['owner', '老板', '今年最后两个月，做一个能上线的小产品，你们先看看值不值得做。', now],
    ['agent', '摘星', '收到。我先让阿舟查同类产品，再给你一页纸结论和三个候选方向。', now],
    ['agent', '阿舟', '已开始查：小工具类、内容类、游戏类各取 5 个样本，重点看留存和变现方式。', now],
  ];
  let seq = 0;
  for (const [kind, name, text, at] of rows) {
    seq += 1;
    studio.db.run(
      'INSERT INTO channel_messages (id, channel_id, seq, author_kind, author_id, author_name, text, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      `seed-${seq}`,
      ch.id,
      seq,
      kind,
      kind === 'owner' ? 'owner' : a.id,
      name,
      text,
      at,
    );
  }

  console.log(JSON.stringify({ dataDir, channelId: ch.id, agents: [a.id, b.id] }, null, 2));
} finally {
  await studio.close();
}