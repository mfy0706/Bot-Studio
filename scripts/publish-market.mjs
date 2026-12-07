#!/usr/bin/env node
// 一键发布插件市场：把 studio/plugins 下所有插件打包成扁平 bundle，更新 index.json，
// 再把它们整体上传到 GitHub Release 的固定 tag（默认 plugins，prerelease，不占 latest）。
// 客户端默认市场地址就是这个 release，所以「加插件」只跑这个脚本，不用发版。
//
// 用法：
//   node scripts/publish-market.mjs              # 只打包到 server/plugin-market/public
//   node scripts/publish-market.mjs --upload      # 打包并上传到 GitHub Release
//   node scripts/publish-market.mjs --upload --tag plugins
//   node scripts/publish-market.mjs --dry-run     # 打包 + 打印将要上传的文件，不发
//
// 需要：git（拿 GitHub token）、curl（上传，支持 HTTPS_PROXY）、仓库默认 mfy0706/Bot-Studio。
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUDIO = path.resolve(HERE, '..');
const PLUGINS = path.join(STUDIO, 'plugins');
const PUBLIC = path.join(STUDIO, 'server', 'plugin-market', 'public');
const REPO = process.env.MARKET_REPO || 'mfy0706/Bot-Studio';

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const argOf = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const UPLOAD = has('--upload');
const DRY = has('--dry-run');
const TAG = argOf('--tag', 'plugins');

const isWin = process.platform === 'win32';

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...opts }).trim();
}

function token() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN.trim();
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  try {
    const out = run('git', ['credential', 'fill'], { input: 'protocol=https\nhost=github.com\n\n' });
    const line = out.split('\n').find((l) => l.startsWith('password='));
    return line ? line.slice('password='.length).trim() : '';
  } catch {
    return '';
  }
}

const TMP = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'market-'));
function body(name, data) {
  const f = path.join(TMP, name);
  fs.writeFileSync(f, data);
  return f;
}

function api(method, url, { json, file, token: tk, headers = {} } = {}) {
  const args = ['-sS', '-X', method, '-H', `Authorization: token ${tk}`, '-H', 'User-Agent: bot-studio-market'];
  let data = null;
  if (json !== undefined) {
    data = body(`body-${crypto.randomUUID()}.json`, JSON.stringify(json));
    args.push('-H', 'Content-Type: application/json', '--data-binary', `@${data}`);
  } else if (file) {
    args.push('-H', 'Content-Type: application/octet-stream', '--data-binary', `@${file}`);
  }
  for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
  args.push(url);
  const out = run('curl', args);
  try {
    return out ? JSON.parse(out) : {};
  } catch {
    return { raw: out };
  }
}

// 1) 打包：所有含 plugin.json 的目录
const dirs = fs
  .readdirSync(PLUGINS, { withFileTypes: true })
  .filter((d) => d.isDirectory() && fs.existsSync(path.join(PLUGINS, d.name, 'plugin.json')))
  .map((d) => path.join(PLUGINS, d.name));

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

// 3) 上传（可选）
if (!UPLOAD) {
  console.log('\n没加 --upload：只更新了本地 public/。要发到客户那边，加 --upload。\n');
  process.exit(process.exitCode ?? 0);
}
if (DRY) {
  console.log('\n[dry-run] 将上传：index.json + ' + [...keep].join(', '));
  process.exit(0);
}

const tk = token();
if (!tk) {
  console.error('\n没有 GitHub token：设置 GH_TOKEN，或先 git credential 登录 github.com。\n');
  process.exit(1);
}

// 固定 tag 的 release：没有就建（prerelease，避免占 latest、影响应用自动更新）
let rel;
try {
  rel = JSON.parse(run('curl', ['-sS', '-H', `Authorization: token ${tk}`, '-H', 'User-Agent: bot-studio-market',
    `https://api.github.com/repos/${REPO}/releases/tags/${TAG}`]));
} catch {
  rel = null;
}
if (!rel || !rel.id) {
  rel = api('POST', `https://api.github.com/repos/${REPO}/releases`, {
    token: tk,
    json: { tag_name: TAG, name: '插件市场（自动更新）', body: 'Bot Studio 插件市场索引与插件包，由 scripts/publish-market.mjs 自动发布。', prerelease: true, draft: false },
  });
  console.log(`  已创建 release：tag=${TAG} id=${rel.id}`);
} else {
  console.log(`  复用 release：tag=${TAG} id=${rel.id}`);
}

const existing = new Map((rel.assets ?? []).map((a) => [a.name, a.id]));
const files = ['index.json', ...[...keep]];
for (const name of files) {
  const abs = path.join(PUBLIC, name);
  if (existing.has(name)) {
    api('DELETE', `https://api.github.com/repos/${REPO}/releases/assets/${existing.get(name)}`, { token: tk });
  }
  const up = api('POST', `https://uploads.github.com/repos/${REPO}/releases/${rel.id}/assets?name=${encodeURIComponent(name)}`, { token: tk, file: abs });
  console.log(`  上传 ${name} → ${up.size ?? up.raw ?? '?'}`);
}

console.log(`\n市场已更新：https://github.com/${REPO}/releases/download/${TAG}/index.json\n`);
