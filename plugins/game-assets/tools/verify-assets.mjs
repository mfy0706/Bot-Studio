#!/usr/bin/env node
// 游戏资产自检：node verify-assets.mjs <项目目录>
// 检查：SOURCES.md 登记的素材是否存在、许可是否可商用、assets/ 有无未登记文件、体积是否超红线、
//      manifest.json 引用的文件是否齐全。
// 只做只读检查，不改任何文件；有错误时退出码 1。
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] ?? '.');
const assetsDir = path.join(root, 'assets');
const sourcesFile = path.join(assetsDir, 'SOURCES.md');

const LICENSE_OK = /CC0|CC[- ]?BY|OFL|MIT|Apache|public domain|公有领域|免费商用|自有|原创|商业许可/i;
const SIZE_LIMITS = [
  { re: /\.(glb|gltf|bin|fbx)$/i, max: 20 * 1024 * 1024, label: '模型' },
  { re: /\.(png|jpe?g|webp|ktx2?)$/i, max: 4 * 1024 * 1024, label: '贴图' },
  { re: /\.(hdr|exr)$/i, max: 12 * 1024 * 1024, label: 'HDRI' },
  { re: /\.(ogg|mp3|wav|m4a)$/i, max: 3 * 1024 * 1024, label: '音频' },
];
const SKIP = new Set(['sources.md', 'manifest.json', 'asset-report.md']);

const errors = [];
const warns = [];
const rel = (p) => path.relative(root, p).split(path.sep).join('/');
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)}MB`;
/** 读文本并去掉 BOM（Windows 记事本/部分工具会带） */
const readText = (p) => fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');

if (!fs.existsSync(assetsDir)) {
  console.error(`✗ 找不到资产目录：${assetsDir}`);
  process.exit(1);
}

/** 解析 SOURCES.md 的 6 列表格 */
function parseRows(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('|')) continue;
    const cells = t.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim().replace(/^`|`$/g, ''));
    if (cells.length < 6) continue;
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    if (/^(名称|name)$/i.test(cells[0])) continue;
    rows.push({ name: cells[0], kind: cells[1], author: cells[2], url: cells[3], license: cells[4], file: cells[5] });
  }
  return rows;
}

/** 递归列出 assets/ 下的文件 */
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (!SKIP.has(e.name.toLowerCase())) out.push(p);
  }
  return out;
}

const files = walk(assetsDir);
const registered = new Set();

// ===== 1. 登记表 =====
let rows = [];
if (!fs.existsSync(sourcesFile)) {
  errors.push('缺少 assets/SOURCES.md（每个素材都要登记来源与许可）');
} else {
  rows = parseRows(readText(sourcesFile));
  if (rows.length === 0) errors.push('assets/SOURCES.md 里没有解析到登记行（需要 6 列表格）');
}

for (const r of rows) {
  if (!r.file) {
    errors.push(`登记行缺少本地路径：${r.name}`);
    continue;
  }
  const abs = path.resolve(root, r.file);
  registered.add(rel(abs).toLowerCase());
  if (!fs.existsSync(abs)) errors.push(`登记了但文件不存在：${r.file}`);
  if (!LICENSE_OK.test(r.license)) errors.push(`许可不可商用或没写清：${r.file}（"${r.license || '空'}"）`);
  if (!r.author || /未知|unknown/i.test(r.author)) warns.push(`没写作者：${r.file}`);
  if (!r.url || !/^https?:\/\//i.test(r.url)) warns.push(`没写来源链接：${r.file}`);
}

// ===== 2. 未登记文件 =====
for (const p of files) {
  const r = rel(p).toLowerCase();
  if (r.endsWith('sources.md')) continue;
  if (!registered.has(r)) warns.push(`未登记资产：${rel(p)}（补进 SOURCES.md，或删掉）`);
}

// ===== 3. 体积红线 =====
let total = 0;
for (const p of files) {
  const size = fs.statSync(p).size;
  total += size;
  const limit = SIZE_LIMITS.find((l) => l.re.test(p));
  if (limit && size > limit.max) {
    warns.push(`${limit.label}体积超标：${rel(p)} ${mb(size)}（建议 ≤ ${mb(limit.max)}，先压缩或换素材）`);
  }
}

// ===== 4. manifest.json =====
const manifestFile = path.join(assetsDir, 'manifest.json');
if (fs.existsSync(manifestFile)) {
  try {
    const m = JSON.parse(readText(manifestFile));
    for (const [key, v] of Object.entries(m ?? {})) {
      const f = typeof v === 'string' ? v : v?.file;
      if (!f) {
        warns.push(`manifest 条目 ${key} 没有 file 字段`);
        continue;
      }
      if (!fs.existsSync(path.join(assetsDir, f))) errors.push(`manifest 引用的文件不存在：${key} → assets/${f}`);
    }
  } catch (e) {
    errors.push(`assets/manifest.json 解析失败：${e.message}`);
  }
}

// ===== 汇报 =====
console.log(`== 资产自检：${root} ==`);
console.log(`登记 ${rows.length} 项 · 文件 ${files.length} 个 · 合计 ${mb(total)}`);
for (const e of errors) console.log(`✗ ${e}`);
for (const w of warns) console.log(`! ${w}`);
console.log(errors.length ? `结论：${errors.length} 个错误、${warns.length} 个警告——先修错误再交付` : `结论：通过（${warns.length} 个警告）`);
process.exit(errors.length ? 1 : 0);
