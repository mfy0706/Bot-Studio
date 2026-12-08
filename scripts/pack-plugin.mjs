// 把一个插件目录打成市场发布包，并更新 public/index.json。
// 用法：node scripts/pack-plugin.mjs plugins/game-studio
//       node scripts/pack-plugin.mjs plugins/game-studio --out server/plugin-market/public
// 产出：<out>/packages/<id>-<version>.bundle.json + <out>/index.json
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUDIO = path.resolve(HERE, '..');

const args = process.argv.slice(2);
const pluginDir = args.find((a) => !a.startsWith('--'));
if (!pluginDir) {
  console.error('用法：node scripts/pack-plugin.mjs <插件目录> [--out <输出目录>]');
  process.exit(2);
}
const outIdx = args.indexOf('--out');
const outDir = path.resolve(outIdx >= 0 ? args[outIdx + 1] : path.join(STUDIO, 'server', 'plugin-market', 'public'));

const src = path.resolve(STUDIO, pluginDir);
const manifest = JSON.parse(fs.readFileSync(path.join(src, 'plugin.json'), 'utf8'));
if (!manifest.id || !manifest.name || !manifest.version) {
  console.error('plugin.json 缺 id / name / version');
  process.exit(2);
}

/** 递归收集文件（跳过 .git、node_modules、隐藏临时目录） */
function collect(dir, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules' || e.name.startsWith('.tmp-')) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...collect(abs, base));
    else out.push({ abs, rel: path.relative(base, abs).split(path.sep).join('/') });
  }
  return out;
}

const files = collect(src).sort((a, b) => a.rel.localeCompare(b.rel));
if (files.length === 0) {
  console.error('插件目录是空的');
  process.exit(2);
}

const bundle = {
  id: manifest.id,
  version: manifest.version,
  files: files.map((f) => {
    const buf = fs.readFileSync(f.abs);
    const text = buf.toString('utf8');
    // 能无损解码成文本就按 utf8 存，否则 base64（图标之类的二进制）
    const isText = Buffer.from(text, 'utf8').equals(buf);
    return isText ? { path: f.rel, content: text } : { path: f.rel, content: buf.toString('base64'), encoding: 'base64' };
  }),
};

const bytes = Buffer.from(JSON.stringify(bundle), 'utf8');
const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
const fileName = `${manifest.id}-${manifest.version}.bundle.json`;

// 扁平放在 public 根：GitHub Release 的资产不能有子目录，本地静态服务也直接认得
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, fileName), bytes);

const indexPath = path.join(outDir, 'index.json');
let index = { version: 1, plugins: [] };
if (fs.existsSync(indexPath)) {
  try {
    index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    if (!Array.isArray(index.plugins)) index.plugins = [];
  } catch {
    console.warn('现有 index.json 解析失败，重建');
  }
}

const entry = {
  id: manifest.id,
  name: manifest.name,
  version: manifest.version,
  description: manifest.description ?? '',
  kind: manifest.kind ?? 'skills',
  category: manifest.category,
  color: manifest.color,
  author: manifest.author,
  stages: manifest.stages ?? [],
  skills: (manifest.skills ?? []).map((s) => path.basename(path.dirname(s))),
  requires: manifest.requires ?? [],
  size: bytes.length,
  sha256,
  download: fileName,
  updatedAt: new Date().toISOString(),
};

index.plugins = [...index.plugins.filter((p) => p.id !== entry.id), entry].sort((a, b) => a.id.localeCompare(b.id));
fs.writeFileSync(indexPath, JSON.stringify(index, null, 2) + '\n');

console.log(`已打包 ${entry.id} v${entry.version}`);
console.log(`  文件数：${files.length}`);
console.log(`  大小：${bytes.length} 字节`);
console.log(`  sha256：${sha256}`);
console.log(`  输出：${path.join(outDir, 'packages', fileName)}`);
console.log(`  索引：${indexPath}（共 ${index.plugins.length} 个插件）`);