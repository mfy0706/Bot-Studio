// 市场端到端自检（需要能访问插件市场地址）：
//   node --import tsx scripts/verify-market.ts [baseUrl]
// 做三件事：列目录 → 安装 → 打印落盘文件；数据目录用临时目录，不碰你的真实数据。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Studio } from '../src/backend/studio.js';

const baseUrl = process.argv[2] ?? process.env.BOT_MARKET_URL ?? '';
if (!baseUrl) {
  console.error('用法：node --import tsx scripts/verify-market.ts <插件市场地址>');
  process.exit(1);
}
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-market-verify-'));
const studio = new Studio({ dataDir, legacyBotRoot: '' });

try {
  await studio.start();
  await studio.handle('settings.set', [{ pluginMarketUrl: baseUrl }]);

  const list = (await studio.handle('plugins.market.list')) as Array<Record<string, unknown>>;
  console.log(`市场地址：${baseUrl}`);
  console.log(`条目数：${list.length}`);
  for (const p of list) {
    console.log(`  - ${p.id} v${p.version}（${p.kind}，${p.size} 字节，已装=${p.installed}）`);
  }
  if (list.length === 0) throw new Error('市场是空的，无法继续验证安装');

  const id = String(list[0].id);
  console.log(`\n开始安装 ${id} …`);
  const installed = (await studio.handle('plugins.market.install', [id])) as Record<string, unknown>;
  console.log(`安装完成：${installed.name} v${installed.version}`);
  console.log(`落盘位置：${installed.path}`);

  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else files.push(path.relative(String(installed.path), p));
    }
  };
  walk(String(installed.path));
  console.log(`文件：${files.join(', ')}`);

  const again = (await studio.handle('plugins.market.list')) as Array<Record<string, unknown>>;
  console.log(`再次列目录：installed=${again[0].installed} installedVersion=${again[0].installedVersion}`);
  console.log(`\n数据目录（自检用，可删）：${dataDir}`);
} finally {
  await studio.close();
}