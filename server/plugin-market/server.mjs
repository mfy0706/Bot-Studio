// Bot Studio 插件市场服务器（零依赖，Node 18+，可直接放云服务器）。
//
// 作用：给客户端提供 index.json + 插件包，并带一个管理页（上传/删除插件）。
// 客户端在「设置 → 插件市场地址」填 http://<你的域名或IP>:8787 即可。
//
// 环境变量：
//   PORT=8787            监听端口
//   HOST=0.0.0.0         监听地址
//   ROOT=./public        数据目录（index.json 与 *.bundle.json）
//   ADMIN_TOKEN=...      管理密码（不设则只能读，不能上传/删除）
//   MAX_MB=8             单个插件包上限
//
// 启动：node server.mjs
// 管理页：http://<host>:8787/
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.ROOT ?? path.join(HERE, 'public'));
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '0.0.0.0';
const TOKEN = (process.env.ADMIN_TOKEN ?? '').trim();
const MAX_BYTES = Number(process.env.MAX_MB ?? 8) * 1024 * 1024;

fs.mkdirSync(ROOT, { recursive: true });
const INDEX_FILE = path.join(ROOT, 'index.json');

function readIndex() {
  try {
    const j = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
    if (!Array.isArray(j.plugins)) j.plugins = [];
    if (!j.version) j.version = 1;
    return j;
  } catch {
    return { version: 1, plugins: [] };
  }
}

function writeIndex(index) {
  index.plugins.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const tmp = `${INDEX_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(index, null, 2) + '\n');
  fs.renameSync(tmp, INDEX_FILE);
}

const okName = (n) => /^[\w.-]+\.bundle\.json$/.test(n);
const okId = (s) => typeof s === 'string' && /^[\w.-]+$/.test(s);

function send(res, code, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(data),
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache',
  });
  res.end(data);
}

function json(res, code, obj) {
  send(res, code, obj);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BYTES) {
        reject(new Error(`超过上限 ${MAX_BYTES / 1024 / 1024}MB`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function authed(req) {
  if (!TOKEN) return false;
  const h = String(req.headers.authorization ?? '');
  const got = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (got.length !== TOKEN.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(TOKEN));
}

/** 从 bundle 里取出 plugin.json，生成索引条目（字段与本地 pack-plugin 保持一致） */
function entryFromBundle(buf) {
  let bundle;
  try {
    bundle = JSON.parse(buf.toString('utf8'));
  } catch {
    throw new Error('不是合法的 JSON（要选 .bundle.json 发布包）');
  }
  if (!okId(bundle.id) || !bundle.version || !Array.isArray(bundle.files)) throw new Error('bundle 缺少 id / version / files');
  const pj = bundle.files.find((f) => f && f.path === 'plugin.json' && typeof f.content === 'string');
  if (!pj) throw new Error('bundle 里没有 plugin.json');
  let mf;
  try {
    mf = JSON.parse(pj.content);
  } catch {
    throw new Error('bundle 里的 plugin.json 解析失败');
  }
  if (mf.id !== bundle.id) throw new Error('plugin.json 的 id 与 bundle 不一致');
  if (String(mf.version) !== String(bundle.version)) throw new Error('plugin.json 的 version 与 bundle 不一致');
  if (!mf.name) throw new Error('plugin.json 缺少 name');
  const fileName = `${bundle.id}-${bundle.version}.bundle.json`;
  return {
    fileName,
    entry: {
      id: mf.id,
      name: mf.name,
      version: String(mf.version),
      description: mf.description ?? '',
      kind: mf.kind ?? 'skills',
      category: mf.category,
      color: mf.color,
      author: mf.author,
      stages: mf.stages ?? [],
      skills: (mf.skills ?? []).map((s) => path.basename(path.dirname(s))),
      requires: mf.requires ?? [],
      size: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      download: fileName,
      updatedAt: new Date().toISOString(),
    },
  };
}

async function handleApi(req, res, urlPath) {
  if (urlPath === '/api/plugins' && req.method === 'GET') {
    const index = readIndex();
    return json(res, 200, { plugins: index.plugins, writable: Boolean(TOKEN) });
  }

  if (urlPath === '/api/auth' && req.method === 'POST') {
    const body = await readBody(req).catch(() => Buffer.from('{}'));
    let token = '';
    try {
      token = JSON.parse(body.toString('utf8') || '{}').token ?? '';
    } catch {
      token = '';
    }
    const ok = TOKEN && token.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(TOKEN));
    return json(res, ok ? 200 : 401, { ok: Boolean(ok) });
  }

  if (urlPath === '/api/upload' && req.method === 'POST') {
    if (!TOKEN) return json(res, 503, { error: '服务器没设 ADMIN_TOKEN，已禁用上传' });
    if (!authed(req)) return json(res, 401, { error: '管理密码不对' });
    let buf;
    try {
      buf = await readBody(req);
    } catch (e) {
      return json(res, 413, { error: e.message });
    }
    let parsed;
    try {
      parsed = entryFromBundle(buf);
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    const dest = path.join(ROOT, parsed.fileName);
    fs.writeFileSync(dest, buf);
    const index = readIndex();
    // 同 id 的旧版本包删掉，避免垃圾堆积；索引里只留最新一次上传
    for (const old of index.plugins.filter((p) => p.id === parsed.entry.id && p.download !== parsed.fileName)) {
      try {
        if (okName(String(old.download))) fs.rmSync(path.join(ROOT, String(old.download)), { force: true });
      } catch {
        // 删不掉不影响发布
      }
    }
    index.plugins = index.plugins.filter((p) => p.id !== parsed.entry.id);
    index.plugins.push(parsed.entry);
    writeIndex(index);
    console.log(`[upload] ${parsed.entry.id} v${parsed.entry.version} (${buf.length} 字节)`);
    return json(res, 200, { ok: true, id: parsed.entry.id, version: parsed.entry.version, size: buf.length });
  }

  if (urlPath === '/api/delete' && req.method === 'POST') {
    if (!TOKEN) return json(res, 503, { error: '服务器没设 ADMIN_TOKEN，已禁用删除' });
    if (!authed(req)) return json(res, 401, { error: '管理密码不对' });
    const body = await readBody(req).catch(() => Buffer.from('{}'));
    let id = '';
    try {
      id = JSON.parse(body.toString('utf8') || '{}').id ?? '';
    } catch {
      id = '';
    }
    if (!okId(id)) return json(res, 400, { error: 'id 不合法' });
    const index = readIndex();
    const hit = index.plugins.find((p) => p.id === id);
    if (!hit) return json(res, 404, { error: '没有这个插件' });
    if (okName(String(hit.download))) fs.rmSync(path.join(ROOT, String(hit.download)), { force: true });
    index.plugins = index.plugins.filter((p) => p.id !== id);
    writeIndex(index);
    console.log(`[delete] ${id}`);
    return json(res, 200, { ok: true });
  }

  return json(res, 404, { error: 'not found' });
}

const server = http.createServer(async (req, res) => {
  const urlPath = decodeURIComponent(String(req.url ?? '/').split('?')[0]);

  if (urlPath.startsWith('/api/')) {
    try {
      return await handleApi(req, res, urlPath);
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
  }

  if (urlPath === '/health') return send(res, 200, 'ok', 'text/plain; charset=utf-8');

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end('Method Not Allowed');
  }

  if (urlPath === '/' || urlPath === '/admin') {
    const html = ADMIN_HTML.replace('__COUNT__', String(readIndex().plugins.length)).replace('__PORT__', String(PORT));
    return send(res, 200, html, 'text/html; charset=utf-8');
  }

  // 只放行：索引、根目录下的插件包（扁平，便于和 GitHub Release 共用）、旧的 packages/ 子目录、
  // 插件依赖的工具体包（tools/ 下放 Blender 便携 zip 这类几百 MB 的文件，插件清单里用 @market/tools/... 引用）
  const allowed =
    urlPath === '/index.json' ||
    urlPath.startsWith('/packages/') ||
    urlPath.startsWith('/tools/') ||
    /^\/[\w.-]+\.bundle\.json$/.test(urlPath);
  if (!allowed) return send(res, 404, 'Not Found', 'text/plain; charset=utf-8');

  const rel = urlPath.replace(/^\/+/, '');
  if (rel.includes('\0') || rel.split('/').some((s) => s === '..' || s === '')) {
    return send(res, 404, 'Not Found', 'text/plain; charset=utf-8');
  }
  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT + path.sep)) return send(res, 404, 'Not Found', 'text/plain; charset=utf-8');

  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Not Found', 'text/plain; charset=utf-8');
    const isBundle = file.endsWith('.bundle.json');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': st.size,
      // 索引实时性要求高；包名带版本，可以长缓存
      'Cache-Control': isBundle ? 'public, max-age=3600' : 'no-cache',
      'Access-Control-Allow-Origin': '*',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Bot Studio 插件市场已启动：http://${HOST}:${PORT}`);
  console.log(`  数据目录：${ROOT}`);
  console.log(`  管理页：http://<你的域名或IP>:${PORT}/`);
  console.log(`  上传功能：${TOKEN ? '已开启（需要管理密码）' : '未开启（请设置 ADMIN_TOKEN 环境变量）'}`);
  console.log(`  客户端配置：设置 → 插件市场地址 = http://<你的域名或IP>:${PORT}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}

// ---- 管理页（单文件，无外部依赖）----
const ADMIN_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Bot Studio 插件市场</title>
<style>
  :root{--bg:#101015;--card:#1a1a22;--line:#2c2c38;--text:#eaeaf2;--muted:#9b9bab;--accent:#8b6cf6;--ok:#4ade80;--red:#f87171}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--text);font:14px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
  .wrap{max-width:980px;margin:0 auto;padding:28px 20px 60px}
  h1{font-size:20px;margin:0 0 4px}
  .sub{color:var(--muted);font-size:12px;margin-bottom:20px}
  .card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin-bottom:16px}
  .row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
  input[type=password],input[type=text]{background:#0b0b10;border:1px solid var(--line);color:var(--text);border-radius:8px;padding:8px 10px;min-width:240px}
  button{background:var(--accent);border:0;color:#fff;border-radius:8px;padding:8px 14px;cursor:pointer}
  button.ghost{background:transparent;border:1px solid var(--line);color:var(--text)}
  button.danger{background:transparent;border:1px solid var(--red);color:var(--red)}
  button:disabled{opacity:.45;cursor:not-allowed}
  #drop{border:2px dashed var(--line);border-radius:10px;padding:22px;text-align:center;color:var(--muted);cursor:pointer}
  #drop.hot{border-color:var(--accent);color:var(--text)}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th,td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--line);vertical-align:top}
  th{color:var(--muted);font-weight:500;font-size:12px}
  .tag{display:inline-block;padding:1px 8px;border-radius:999px;background:rgba(139,108,246,.16);color:#c9b9ff;font-size:11px}
  .muted{color:var(--muted)}
  code{background:#0b0b10;padding:2px 6px;border-radius:6px;font-size:12px}
  #msg{margin-top:10px;font-size:13px;min-height:20px}
</style>
</head>
<body>
<div class="wrap">
  <h1>Bot Studio 插件市场</h1>
  <div class="sub">当前共 <b id="count">__COUNT__</b> 个插件 · 客户端在市场地址里填 <code id="addr"></code></div>

  <div class="card">
    <div class="row">
      <input id="token" type="password" placeholder="管理密码（ADMIN_TOKEN）">
      <button id="save" class="ghost">验证并记住</button>
      <span id="authState" class="muted">未验证</span>
    </div>
    <div id="msg"></div>
  </div>

  <div class="card">
    <div id="drop">把打包好的 <b>*.bundle.json</b> 拖到这里，或点击选择文件（可多选）<br>
      <span class="muted">在本地项目里执行：node scripts/pack-plugin.mjs plugins/你的插件</span>
    </div>
    <input id="file" type="file" accept=".json,application/json" multiple style="display:none">
    <div class="row" style="margin-top:12px">
      <button id="refresh" class="ghost">刷新列表</button>
      <span class="muted">同 id 再上传一次即为更新版本</span>
    </div>
  </div>

  <div class="card">
    <table>
      <thead><tr><th>插件</th><th>版本</th><th>类型</th><th>业务</th><th>大小</th><th>更新时间</th><th></th></tr></thead>
      <tbody id="list"><tr><td colspan="7" class="muted">加载中…</td></tr></tbody>
    </table>
  </div>
</div>
<script>
  var state = { token: localStorage.getItem('bot-market-token') || '' };
  var $ = function (id) { return document.getElementById(id); };
  function fmt(n) { return n > 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
  function note(text, bad) { var m = $('msg'); m.textContent = text; m.style.color = bad ? 'var(--red)' : 'var(--ok)'; }
  $('addr').textContent = location.origin;
  if (state.token) { $('token').value = state.token; }

  async function verify() {
    if (!state.token) return note('先填管理密码', true);
    var r = await fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: state.token }) });
    if (r.ok) { localStorage.setItem('bot-market-token', state.token); $('authState').textContent = '已验证'; return true; }
    $('authState').textContent = '密码不对'; note('密码不对', true); return false;
  }

  async function load() {
    var r = await fetch('/api/plugins');
    var d = await r.json();
    $('count').textContent = d.plugins.length;
    if (!d.writable) note('服务器没设 ADMIN_TOKEN：只能下载，不能上传', true);
    var rows = d.plugins.map(function (p) {
      return '<tr><td><b>' + p.name + '</b><br><span class="muted">' + p.id + ' · ' + (p.description || '').slice(0, 60) + '</span></td>' +
        '<td>' + p.version + '</td><td><span class="tag">' + p.kind + '</span></td><td class="muted">' + (p.category || '—') + '</td><td>' + fmt(p.size) + '</td>' +
        '<td class="muted">' + new Date(p.updatedAt).toLocaleString() + '</td>' +
        '<td><a href="/' + p.download + '" target="_blank" class="muted">下载</a> ' +
        '<button class="danger" data-del="' + p.id + '">删除</button></td></tr>';
    });
    $('list').innerHTML = rows.length ? rows.join('') : '<tr><td colspan="6" class="muted">还没有插件，先上传一个 bundle</td></tr>';
    Array.prototype.forEach.call(document.querySelectorAll('[data-del]'), function (b) {
      b.onclick = function () { del(b.getAttribute('data-del')); };
    });
  }

  async function upload(files) {
    if (!state.token) return note('先填管理密码', true);
    for (var i = 0; i < files.length; i++) {
      var text = await files[i].text();
      var r = await fetch('/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' }, body: text });
      var d = await r.json().catch(function () { return {}; });
      if (!r.ok) return note('上传失败：' + (d.error || r.status), true);
      note('已发布 ' + d.id + ' v' + d.version);
    }
    load();
  }

  async function del(id) {
    if (!confirm('确定删除 ' + id + '？')) return;
    var r = await fetch('/api/delete', { method: 'POST', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id }) });
    var d = await r.json().catch(function () { return {}; });
    if (!r.ok) return note('删除失败：' + (d.error || r.status), true);
    note('已删除 ' + id); load();
  }

  $('save').onclick = function () { state.token = $('token').value.trim(); verify(); };
  $('refresh').onclick = load;
  $('drop').onclick = function () { $('file').click(); };
  $('file').onchange = function (e) { upload(e.target.files); e.target.value = ''; };
  ['dragenter', 'dragover'].forEach(function (t) { $('drop').addEventListener(t, function (e) { e.preventDefault(); $('drop').classList.add('hot'); }); });
  ['dragleave', 'drop'].forEach(function (t) { $('drop').addEventListener(t, function (e) { e.preventDefault(); $('drop').classList.remove('hot'); }); });
  $('drop').addEventListener('drop', function (e) { if (e.dataTransfer.files.length) upload(e.dataTransfer.files); });
  if (state.token) verify();
  load();
</script>
</body>
</html>`;
