// 插件市场测试：真实 HTTP（本地起服务）→ 下载 → 校验 → 落盘。
// 覆盖：正常安装、sha256 不符拒绝、路径穿越拒绝、更新保留旧版本可回滚。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { PluginMarket } from './pluginMarket.js';
import { Plugins } from './plugins.js';

interface Bundle {
  id: string;
  version: string;
  files: Array<{ path: string; content: string }>;
}

async function marketServer(bundle: Bundle | (() => Bundle), opts: { sha?: string; size?: number } = {}) {
  const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    if (url === '/index.json') {
      const b = typeof bundle === 'function' ? bundle() : bundle;
      const bytes = Buffer.from(JSON.stringify(b));
      const sha = opts.sha ?? crypto.createHash('sha256').update(bytes).digest('hex');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        version: 1,
        plugins: [{
          id: b.id, name: '测试插件', version: b.version, description: 'test', kind: 'skills',
          size: opts.size ?? bytes.length, sha256: sha, download: `packages/${b.id}.bundle.json`,
        }],
      }));
    }
    if (url.startsWith('/packages/')) {
      const b = typeof bundle === 'function' ? bundle() : bundle;
      const bytes = Buffer.from(JSON.stringify(b));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(bytes);
    }
    res.writeHead(404);
    res.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { baseUrl: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

function makeDeps(baseUrl: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-market-test-'));
  const builtin = path.join(root, 'builtin');
  const user = path.join(root, 'user');
  fs.mkdirSync(builtin, { recursive: true });
  let enabled: string[] = [];
  const plugins = new Plugins(builtin, user, () => enabled, (ids) => (enabled = ids));
  const market = new PluginMarket({ baseUrl: () => baseUrl, plugins, userRoot: user, trashRoot: path.join(user, '.trash') });
  return { root, user, plugins, market, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const goodBundle: Bundle = {
  id: 'demo-skill',
  version: '1.0.0',
  files: [
    { path: 'plugin.json', content: JSON.stringify({ id: 'demo-skill', name: '演示技能包', version: '1.0.0', description: '测试用', kind: 'skills' }) },
    { path: 'skills/demo/SKILL.md', content: '---\ndescription: 演示技能\n---\n\n# 演示\n' },
  ],
};

test('市场：能列目录；点安装才下载并落盘', async (t) => {
  const srv = await marketServer(goodBundle);
  const d = makeDeps(srv.baseUrl);
  t.after(async () => {
    await srv.close();
    d.cleanup();
  });

  const list = await d.market.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].installed, false, '还没安装');
  assert.equal(fs.existsSync(path.join(d.user, 'demo-skill')), false, '只看列表不应下载任何文件');

  const view = await d.market.install('demo-skill');
  assert.equal(view.id, 'demo-skill');
  assert.equal(view.name, '演示技能包');
  assert.ok(fs.existsSync(path.join(d.user, 'demo-skill', 'plugin.json')));
  assert.ok(fs.existsSync(path.join(d.user, 'demo-skill', 'skills', 'demo', 'SKILL.md')));

  const after = await d.market.list();
  assert.equal(after[0].installed, true);
  assert.equal(after[0].installedVersion, '1.0.0');
});

test('市场：sha256 不符必须拒绝，且不留半成品', async (t) => {
  const srv = await marketServer(goodBundle, { sha: '0'.repeat(64) });
  const d = makeDeps(srv.baseUrl);
  t.after(async () => {
    await srv.close();
    d.cleanup();
  });
  await assert.rejects(() => d.market.install('demo-skill'), /sha256 校验失败/);
  assert.equal(fs.existsSync(path.join(d.user, 'demo-skill')), false);
});

test('市场：路径穿越必须拒绝', async (t) => {
  const evil: Bundle = {
    id: 'evil',
    version: '1.0.0',
    files: [
      { path: 'plugin.json', content: JSON.stringify({ id: 'evil', name: '坏插件', version: '1.0.0' }) },
      { path: '../../escaped.txt', content: '不该写出去' },
    ],
  };
  const srv = await marketServer(evil);
  const d = makeDeps(srv.baseUrl);
  t.after(async () => {
    await srv.close();
    d.cleanup();
  });
  await assert.rejects(() => d.market.install('evil'), /路径穿越/);
  assert.equal(fs.existsSync(path.join(d.root, 'escaped.txt')), false);
});

test('市场：装到用户目录的同 id 插件，会覆盖内置那份（不能让内置遮住）', async (t) => {
  const srv = await marketServer(goodBundle);
  const d = makeDeps(srv.baseUrl);
  // 内置目录里先放一个同 id 的旧版本
  fs.mkdirSync(path.join(d.root, 'builtin', 'demo-skill'), { recursive: true });
  fs.writeFileSync(
    path.join(d.root, 'builtin', 'demo-skill', 'plugin.json'),
    JSON.stringify({ id: 'demo-skill', name: '内置演示', version: '0.9.0', kind: 'skills' }),
  );
  t.after(async () => {
    await srv.close();
    d.cleanup();
  });

  const before = d.plugins.list();
  assert.equal(before.length, 1, '同 id 只应出现一次');
  assert.equal(before[0].source, 'builtin');
  const marketBefore = await d.market.list();
  assert.equal(marketBefore[0].installed, false, '内置版本不算市场已安装，否则点不了安装');

  const view = await d.market.install('demo-skill');
  assert.equal(view.source, 'user', '装到用户目录后应取用户那份');
  assert.equal(view.version, '1.0.0');
  const after = d.plugins.list();
  assert.equal(after.length, 1, '仍然只出现一次');
  assert.equal(after[0].source, 'user');
  assert.equal(after[0].path, path.join(d.user, 'demo-skill'));
});

test('市场：更新时旧版本进回收区，可回滚', async (t) => {
  let v: Bundle = goodBundle;
  const srv = await marketServer(() => v);
  const d = makeDeps(srv.baseUrl);
  t.after(async () => {
    await srv.close();
    d.cleanup();
  });
  await d.market.install('demo-skill');
  v = { ...goodBundle, version: '1.1.0', files: [
    { path: 'plugin.json', content: JSON.stringify({ id: 'demo-skill', name: '演示技能包', version: '1.1.0', kind: 'skills' }) },
    { path: 'skills/demo/SKILL.md', content: 'v1.1' },
  ] };
  const updated = await d.market.install('demo-skill');
  assert.equal(updated.version, '1.1.0');
  const trash = fs.readdirSync(path.join(d.user, '.trash'));
  assert.equal(trash.length, 1, '旧版本应留在回收区');
  assert.ok(fs.existsSync(path.join(d.user, '.trash', trash[0], 'plugin.json')));
});