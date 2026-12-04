// 给演示数据里的助手工作区补几个文件（资料库截图用）。
// 用法：node --import tsx scripts/add-demo-files.ts <数据目录>
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dataDir = process.argv[2];
if (!dataDir) {
  console.error('用法：node --import tsx scripts/add-demo-files.ts <数据目录>');
  process.exit(2);
}

const db = new DatabaseSync(path.join(dataDir, 'studio.db'), { readOnly: true });
const rows = db.prepare('SELECT json FROM agents').all() as Array<{ json: string }>;
const agents = rows.map((r) => JSON.parse(r.json) as { name: string; workspacePath: string });

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAOklEQVR42mNkYPhfz0AEYBxVSF+FjAxQ8x8ZGBgY/6OIMzAwMP5HFWdgYPiPIs7AwPAfVZyBgeE/qjgDAwMAoBgP0m1mS9kAAAAASUVORK5CYII=',
  'base64',
);

for (const a of agents) {
  const base = a.workspacePath;
  fs.mkdirSync(path.join(base, 'notes'), { recursive: true });
  fs.mkdirSync(path.join(base, 'data'), { recursive: true });
  fs.mkdirSync(path.join(base, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(base, 'notes', '设计草案.md'), `# 设计草案\n\n- 目标：两个月内做出第一个能上线的小产品\n- 负责人：${a.name}\n`, 'utf8');
  fs.writeFileSync(path.join(base, 'data', '竞品.csv'), 'name,users,pricing\nA,1200,free\nB,800,9.9\n', 'utf8');
  fs.writeFileSync(path.join(base, 'assets', 'cover.png'), png);
  console.log(`已写入：${base}`);
}
db.close();