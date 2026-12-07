#!/usr/bin/env node
// 交付闸门：检查一个游戏项目"能不能交"。
// 用法：node plugins/game-quality-gates/tools/gate.mjs <项目目录>
// 退出码 0 = 通过（可能有警告），1 = 有必须修的错误。
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] ?? '.');
const errors = [];
const warnings = [];
const ok = [];

const abs = (p) => path.join(root, p);
const exists = (p) => fs.existsSync(abs(p));

function requireFile(rel, why) {
  if (exists(rel)) ok.push(`有 ${rel}`);
  else errors.push(`缺少 ${rel}${why ? `（${why}）` : ''}`);
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.name === 'node_modules' || d.name === '.git' || d.name === 'docs' || d.name === 'dist') continue;
    const p = path.join(dir, d.name);
    if (d.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function sizeOf(rel) {
  try {
    return fs.statSync(abs(rel)).size;
  } catch {
    return 0;
  }
}

// 1) 必交文档
requireFile('docs/art-direction.md', '美术方向：色板/字体/参考');
requireFile('docs/report.md', '交付说明：怎么跑、证据、已知问题');
if (exists('assets')) requireFile('assets/SOURCES.md', '素材来源与许可');

// 2) 入口与构建产物
const hasIndex = exists('index.html');
const hasDist = exists('dist');
if (!hasIndex && !hasDist) errors.push('既没有 index.html 也没有 dist/：找不到可运行的入口');
if (hasIndex) ok.push('有 index.html');
if (hasDist) {
  ok.push('有 dist/ 构建产物');
  const distSize = walkDirSize(abs('dist'));
  const mb = distSize / 1024 / 1024;
  if (mb > 8) errors.push(`dist 体积 ${mb.toFixed(1)}MB 超过 8MB 红线（首包不要塞大模型/音频）`);
  else ok.push(`dist 体积 ${mb.toFixed(1)}MB`);
} else {
  warnings.push('没有 dist/：如果这是源码项目，交付前请先跑构建');
}

function walkDirSize(dir) {
  let total = 0;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) total += walkDirSize(p);
    else total += fs.statSync(p).size;
  }
  return total;
}

// 3) 单个资源红线
const limits = [
  [/\.(glb|gltf)$/i, 20, '模型'],
  [/\.(png|jpg|jpeg|webp)$/i, 4, '贴图'],
  [/\.(hdr|exr)$/i, 12, 'HDRI'],
  [/\.(ogg|mp3|wav)$/i, 3, '音频'],
];
for (const file of walk(root)) {
  const rel = path.relative(root, file).replace(/\\/g, '/');
  const size = fs.statSync(file).size / 1024 / 1024;
  for (const [re, max, label] of limits) {
    if (re.test(file) && size > max) errors.push(`${label} ${rel} 有 ${size.toFixed(1)}MB，超过 ${max}MB（先压缩或换素材）`);
  }
}

// 4) 占位物与临时标记
const srcFiles = walk(root).filter((f) => /\.(js|mjs|ts|tsx|jsx|html|css|glsl|frag|vert)$/i.test(f));
let placeholders = 0;
let todos = 0;
let logs = 0;
for (const file of srcFiles) {
  const text = fs.readFileSync(file, 'utf8');
  const rel = path.relative(root, file).replace(/\\/g, '/');
  const hit = (text.match(/占位|placeholder|TODO|FIXME/g) ?? []).length;
  const todo = (text.match(/TODO|FIXME/g) ?? []).length;
  const logCount = (text.match(/console\.log\(/g) ?? []).length;
  if (/占位|placeholder/i.test(text)) placeholders++;
  todos += todo;
  logs += logCount;
  if (todo > 0) warnings.push(`${rel} 有 ${todo} 处 TODO/FIXME`);
}
if (placeholders > 0) warnings.push(`${placeholders} 个源文件里还有「占位/placeholder」，交付前确认是否已换成真素材`);

// 5) 基础 HTML 检查
if (hasIndex) {
  const html = fs.readFileSync(abs('index.html'), 'utf8');
  if (!/<title>[^<]{2,}<\/title>/i.test(html)) errors.push('index.html 没有像样的 <title>');
  if (!/viewport/i.test(html)) warnings.push('index.html 缺少 viewport meta（手机上会缩放错乱）');
  if (/src="http(s)?:\/\//i.test(html)) warnings.push('index.html 直接引用了远程脚本：离线或被墙时会白屏，建议本地化');
}

// 6) 报告里必须有证据关键字
if (exists('docs/report.md')) {
  const rep = fs.readFileSync(abs('docs/report.md'), 'utf8');
  if (rep.trim().length < 200) errors.push('docs/report.md 太短：至少写清怎么跑、验收证据、已知问题');
  if (!/FPS|帧率|fps/.test(rep)) warnings.push('report.md 里没有帧率/FPS 记录');
  if (!/console|控制台/.test(rep)) warnings.push('report.md 里没有 console 检查结论');
}

// 输出
console.log(`\n=== 交付闸门：${root} ===`);
for (const o of ok) console.log(`  OK   ${o}`);
for (const w of warnings) console.log(`  WARN ${w}`);
for (const e of errors) console.log(`  FAIL ${e}`);
console.log(`\n结果：${errors.length} 个错误，${warnings.length} 个警告${todos || logs ? `（TODO ${todos} 处，console.log ${logs} 处）` : ''}\n`);
process.exit(errors.length ? 1 : 0);
