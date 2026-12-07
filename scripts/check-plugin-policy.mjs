#!/usr/bin/env node
// 插件分发红线（2026-12-07 起）：
//   · 现有 14 个内置插件保留在公开仓库里（历史不动）；
//   · 新插件（含付费插件）只能放 paid-plugins/ —— 该目录已 gitignore，只在本机/服务器；
//   · 发布走 `node scripts/publish-market.mjs --upload`，只上传到自有市场服务器；
//   · 新插件不得再进 plugins/，也不得被打进公开发布的安装包。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 2026-12-07 之前已经在公开仓库里的插件，允许保留
const LEGACY = new Set([
  'game-2d-canvas',
  'game-3d-three',
  'game-art-direction',
  'game-assets',
  'game-audio',
  'game-juice-ui',
  'game-mcp-blender',
  'game-mcp-chrome-devtools',
  'game-mcp-godot',
  'game-mcp-playwright',
  'game-mcp-unity',
  'game-one-liner',
  'game-quality-gates',
  'game-shaders-materials',
]);

const STUDIO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGINS = path.join(STUDIO, 'plugins');
const problems = [];

if (fs.existsSync(PLUGINS)) {
  for (const d of fs.readdirSync(PLUGINS, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const manifest = path.join(PLUGINS, d.name, 'plugin.json');
    if (!fs.existsSync(manifest)) continue;
    let id = d.name;
    try {
      id = JSON.parse(fs.readFileSync(manifest, 'utf8')).id || d.name;
    } catch {
      problems.push(`plugins/${d.name}/plugin.json 解析失败`);
      continue;
    }
    if (!LEGACY.has(id)) {
      problems.push(`plugins/ 里出现了新增插件「${id}」：新插件请放 paid-plugins/，只发服务器，不进 git`);
    }
  }
}

// 防止用 `git add -f` 绕过 .gitignore
try {
  const tracked = execFileSync('git', ['ls-files', 'plugins'], { cwd: STUDIO, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  const badDirs = new Set();
  for (const f of tracked) {
    const seg = f.split(/[\\/]/)[1];
    if (seg && !LEGACY.has(seg)) badDirs.add(seg);
  }
  for (const seg of badDirs) problems.push(`git 里跟踪了白名单外的插件目录：plugins/${seg}`);
} catch {
  // 不是 git 工作区时跳过（比如从安装包内运行）
}

if (problems.length) {
  console.error('\n插件分发检查未通过：');
  for (const p of problems) console.error(`  · ${p}`);
  console.error('\n正确做法：把新插件移到 paid-plugins/<id>/，然后用');
  console.error('  node scripts/publish-market.mjs --upload');
  console.error('发布到市场服务器（43.139.206.9）。\n');
  process.exit(1);
}

console.log(`插件分发检查通过：plugins/ 仍是原有 ${LEGACY.size} 个；新插件请放 paid-plugins/。`);
