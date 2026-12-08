#!/usr/bin/env node
// 一键发布插件市场：打包 plugins/（历史内置）与 paid-plugins/（新插件，已 gitignore）里的所有插件，
// 更新 index.json，再上传到自己的市场服务器（默认 root@43.139.206.9:/root/botstudio-market/public）。
// 注意：新插件只放 paid-plugins/，不进公开仓库，也不打进安装包。
//
// 用法：
//   node scripts/publish-market.mjs              # 只打包到 server/plugin-market/public
//   node scripts/publish-market.mjs --upload     # 打包并通过 scp 上传到市场服务器
//   node scripts/publish-market.mjs --dry-run    # 打包 + 打印将要上传的文件，不发
//
// 环境变量：MARKET_HOST（默认 root@43.139.206.9）、MARKET_DIR（默认 /root/botstudio-market/public）
// 依赖：能免密 ssh/scp 到市场服务器。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUDIO = path.resolve(HERE, '..');
const PLUGINS = path.join(STUDIO, 'plugins');
const PUBLIC = path.join(STUDIO, 'server', 'plugin-market', 'public');
const HOST = process.env.MARKET_HOST || 'root@43.139.206.9';
const REMOTE_DIR = process.env.MARKET_DIR || '/root/botstudio-market/public';

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const UPLOAD = has('--upload');
const DRY = has('--dry-run');

function run(cmd, args, opts = {}) {
  // stdio: 'inherit' 时 execFileSync 返回 null，直接 .trim() 会崩（scp 用 inherit 传进度）
  const out = execFileSync(cmd, args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...opts });
  return String(out ?? '').trim();
}

// 1) 打包：plugins/（历史内置）+ paid-plugins/（新插件，已在 .gitignore 里）
const PLUGIN_ROOTS = [PLUGINS, ...(process.env.PLUGIN_DIRS ? process.env.PLUGIN_DIRS.split(path.delimiter) : [path.join(STUDIO, 'paid-plugins')])];
const dirs = [];
for (const root of PLUGIN_ROOTS) {
  if (!root || !fs.existsSync(root)) continue;
  for (const d of fs.readdirSync(root, { withFileTypes: true })) {
    if (d.isDirectory() && fs.existsSync(path.join(root, d.name, 'plugin.json'))) dirs.push(path.join(root, d.name));
  }
}

// 同一个 id 出现两次会互相覆盖，直接拦下来
const seenIds = new Map();
for (const d of dirs) {
  let id = path.basename(d);
  try {
    id = JSON.parse(fs.readFileSync(path.join(d, 'plugin.json'), 'utf8')).id || id;
  } catch {
    console.error(`  FAIL ${d}：plugin.json 解析失败`);
    process.exit(1);
  }
  if (seenIds.has(id)) {
    console.error(`  FAIL 插件 id 重复：${id}\n    ${seenIds.get(id)}\n    ${d}`);
    process.exit(1);
  }
  seenIds.set(id, d);
}

console.log(`\n=== 打包 ${dirs.length} 个插件 ===`);
for (const d of dirs) {
  try {
    run(process.execPath, [path.join(STUDIO, 'scripts', 'pack-plugin.mjs'), d]);
    console.log(`  OK   ${path.basename(d)}`);
  } catch (e) {
    console.error(`  FAIL ${path.basename(d)}：${e.stderr?.toString().trim() || e.message}`);
    process.exitCode = 1;
  }
}

// 2) 清理过期包（index 里不再引用的 bundle）
const index = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'index.json'), 'utf8'));
const keep = new Set(index.plugins.map((p) => p.download));
for (const f of fs.readdirSync(PUBLIC)) {
  if (f.endsWith('.bundle.json') && !keep.has(f)) {
    fs.rmSync(path.join(PUBLIC, f));
    console.log(`  清理旧包 ${f}`);
  }
}
console.log(`\n索引：${index.plugins.length} 个插件 → ${PUBLIC}`);

// 3) 上传（可选）：只到自己的市场服务器，不发 GitHub
if (!UPLOAD) {
  console.log('\n没加 --upload：只更新了本地 public/。要发到客户那边，加 --upload。\n');
  process.exit(process.exitCode ?? 0);
}
const files = ['index.json', ...[...keep]];
if (DRY) {
  console.log(`\n[dry-run] 将上传到 ${HOST}:${REMOTE_DIR}：` + files.join(', '));
  process.exit(0);
}

try {
  run('ssh', ['-o', 'BatchMode=yes', HOST, `mkdir -p ${REMOTE_DIR}`]);
  run('scp', ['-q', ...files.map((f) => path.join(PUBLIC, f)), `${HOST}:${REMOTE_DIR}/`], { stdio: 'inherit' });
  console.log(`\n已上传 ${files.length} 个文件到 ${HOST}:${REMOTE_DIR}\n`);
} catch (e) {
  console.error(`\n上传失败：${e.stderr?.toString().trim() || e.message}\n先确认能免密 ssh ${HOST}。\n`);
  process.exit(1);
}
