#!/usr/bin/env node
// 一句话做游戏前的环境自检：只报告，不改任何东西。
// 用法：node plugins/game-one-liner/tools/check-env.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const isWin = process.platform === 'win32';

function tryRun(cmd, args = ['--version']) {
  // Windows 上 npx 实际是 npx.cmd：先直接试，失败再补后缀（不用 shell，避免参数拼接告警）
  const attempts = isWin && !/\.(exe|cmd|bat)$/i.test(cmd) ? [cmd, `${cmd}.cmd`] : [cmd];
  for (const c of attempts) {
    try {
      const out = execFileSync(c, args, { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      return out.trim().split('\n')[0];
    } catch {
      // 试下一个
    }
  }
  return null;
}

function which(name) {
  try {
    const out = execFileSync(isWin ? 'where.exe' : 'which', [name], { encoding: 'utf8', timeout: 8_000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return out.trim().split('\n')[0];
  } catch {
    return null;
  }
}

function findBlender() {
  const cli = which('blender');
  if (cli) return cli;
  const guesses = isWin
    ? ['C:\\Program Files\\Blender Foundation', 'D:\\Program Files\\Blender Foundation']
    : ['/Applications/Blender.app', '/usr/local/bin/blender', '/usr/bin/blender'];
  for (const g of guesses) {
    if (!fs.existsSync(g)) continue;
    if (!isWin) return g;
    for (const d of fs.readdirSync(g)) {
      const exe = path.join(g, d, 'blender.exe');
      if (fs.existsSync(exe)) return exe;
    }
  }
  return null;
}

const rows = [];
const add = (name, ok, detail, hint) => rows.push({ name, ok, detail, hint });

const node = tryRun('node');
add('Node.js', Boolean(node), node ?? '没找到', '装 Node 20+：https://nodejs.org');

const npxPath = which('npx');
add('npx', Boolean(npxPath), npxPath ?? '没找到', '随 Node 一起装，重装 Node 即可');

const uvx = tryRun('uvx');
add('uvx（Blender MCP 用）', Boolean(uvx), uvx ?? '没找到', '装 uv：https://docs.astral.sh/uv/getting-started/installation/');

const blender = findBlender();
add('Blender', Boolean(blender), blender ?? '没找到', '装 Blender 4.x，并在偏好设置里启用 MCP 插件（blender_mcp）');

const opengame = which('opengame') ? tryRun('opengame', ['--help']) : null;
add(
  'OpenGame（一句话自动生成）',
  Boolean(opengame),
  opengame ? '已安装' : '没找到',
  'git clone https://github.com/leigest519/OpenGame && cd OpenGame && npm install && npm run build && npm link',
);

const keyNames = ['OPENAI_API_KEY', 'OPENGAME_IMAGE_API_KEY', 'OPENGAME_REASONING_API_KEY'];
const keys = keyNames.filter((k) => Boolean(process.env[k]));
add('模型/素材 Key', keys.length > 0, keys.length ? `已设置：${keys.join('、')}` : '一个都没设置', 'OpenGame 至少要 OPENAI_API_KEY；图像/视频/音频各要单独配 key');

const mem = os.totalmem() / 1024 / 1024 / 1024;
add('内存', mem >= 7, `${mem.toFixed(1)} GB`, 'Blender + 浏览器同时开建议 16GB');

console.log('\n=== 一句话做游戏 · 环境自检 ===\n');
for (const r of rows) {
  console.log(`  ${r.ok ? 'OK  ' : 'MISS'}  ${r.name}：${r.detail}`);
  if (!r.ok) console.log(`         → ${r.hint}`);
}
const missing = rows.filter((r) => !r.ok).map((r) => r.name);
console.log('\n结论：');
if (missing.length === 0) console.log('  全部就绪，可以走「OpenGame 一句话」路线。');
else console.log(`  缺少 ${missing.length} 项（${missing.join('、')}）。缺什么就退到对应路线：没有 OpenGame → 用 three.js 起步工程；没有 Blender → 先用 CC0 模型（game-assets）。`);
console.log('');
