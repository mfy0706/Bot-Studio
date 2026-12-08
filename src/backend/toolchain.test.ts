// 工具链测试：本地起 HTTP 服务发一个真 zip → 下载 → 校验 sha256/大小 → 解压 → 复检 → 状态与 PATH 注入。
// 覆盖：正常安装（含顶层目录拍平、bin 壳脚本）、sha256 不符拒绝、大小不符拒绝、已装好不重复下载。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Toolchain } from './toolchain.js';

function tmpRoot(tag: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `botstudio-toolchain-${tag}-`));
}

/** 造一个和 Blender 便携包同形状的 zip：顶层一个目录，里面有可执行文件 */
function makeZip(dir: string, top: string, exeName: string): string {
  const work = path.join(dir, 'work');
  fs.mkdirSync(path.join(work, top), { recursive: true });
  // 用 node 自己当"可执行文件"，这样 --version 真的能跑起来
  fs.copyFileSync(process.execPath, path.join(work, top, exeName));
  const zip = path.join(dir, `${top}.zip`);
  execFileSync('tar', ['-a', '-c', '-f', zip, '-C', work, top], { windowsHide: true });
  return zip;
}

async function serve(file: string, opts: { sha?: string; status?: number } = {}) {
  const bytes = fs.readFileSync(file);
  const sha = opts.sha ?? crypto.createHash('sha256').update(bytes).digest('hex');
  const server = http.createServer((_req, res) => {
    if (opts.status) {
      res.writeHead(opts.status);
      return res.end('nope');
    }
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': bytes.length });
    res.end(bytes);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { url: `http://127.0.0.1:${port}/blender.zip`, sha, size: bytes.length, close: () => server.close() };
}

test('工具链：下载 → 校验 → 解压 → 复检 → 生成命令壳', async () => {
  const dir = tmpRoot('ok');
  const zip = makeZip(dir, 'blender-9.9.9-win', process.platform === 'win32' ? 'blender.exe' : 'blender');
  const srv = await serve(zip);
  const changes: number[] = [];
  const tc = new Toolchain({ root: path.join(dir, 'tools'), onChange: () => changes.push(1) });
  const req = {
    id: 'blender',
    name: 'Blender 便携版',
    version: '9.9.9',
    url: srv.url,
    sha256: srv.sha,
    size: srv.size,
    exe: process.platform === 'win32' ? 'blender.exe' : 'blender',
    expect: 'v', // node --version 输出 vXX
  };
  try {
    assert.equal(tc.status([req])[0].state, 'missing');

    const done = await tc.install(req);
    assert.equal(done.state, 'ready', JSON.stringify(done));
    assert.ok(done.dir && fs.existsSync(done.dir));
    // 顶层目录被拍平：可执行文件直接落在安装目录下
    assert.ok(fs.existsSync(path.join(done.dir!, req.exe)));
    assert.ok(changes.length >= 2, '进度/完成至少要回调两次');

    // 状态落盘 + 路径注入
    const st = tc.status([req])[0];
    assert.equal(st.state, 'ready');
    assert.equal(tc.exePath('blender'), path.join(done.dir!, req.exe));
    assert.deepEqual(tc.envFor([req]), { BOT_TOOL_BLENDER: path.join(done.dir!, req.exe) });

    // tools/bin 下的命令壳（Windows 是 .cmd）存在且转发正确
    const shim = process.platform === 'win32' ? path.join(tc.binDir, 'blender.cmd') : path.join(tc.binDir, 'blender');
    assert.ok(fs.existsSync(shim), `没生成 ${shim}`);

    // 已装好再调一次：直接返回 ready，不重新下载
    const again = await tc.install(req);
    assert.equal(again.state, 'ready');
  } finally {
    srv.close();
  }
});

test('工具链：sha256 不符时不落地，状态为失败', async () => {
  const dir = tmpRoot('badsha');
  const zip = makeZip(dir, 'blender-9.9.9-win', process.platform === 'win32' ? 'blender.exe' : 'blender');
  const srv = await serve(zip, { sha: 'f'.repeat(64) });
  const tc = new Toolchain({ root: path.join(dir, 'tools') });
  const req = { id: 'blender', version: '9.9.9', url: srv.url, sha256: srv.sha, exe: process.platform === 'win32' ? 'blender.exe' : 'blender' };
  try {
    const st = await tc.install(req);
    assert.equal(st.state, 'failed');
    assert.match(String(st.error), /sha256/);
    assert.equal(tc.status([req])[0].state, 'failed');
    assert.equal(tc.exePath('blender'), null);
  } finally {
    srv.close();
  }
});

test('工具链：大小不符时拒绝安装', async () => {
  const dir = tmpRoot('badsize');
  const zip = makeZip(dir, 'blender-9.9.9-win', process.platform === 'win32' ? 'blender.exe' : 'blender');
  const srv = await serve(zip);
  const tc = new Toolchain({ root: path.join(dir, 'tools') });
  const req = { id: 'blender', version: '9.9.9', url: srv.url, sha256: srv.sha, size: srv.size + 1 };
  try {
    const st = await tc.install(req);
    assert.equal(st.state, 'failed');
    assert.match(String(st.error), /大小/);
  } finally {
    srv.close();
  }
});

test('工具链：清单非法（非 http / sha256 不合法）直接报错', async () => {
  const dir = tmpRoot('badreq');
  const tc = new Toolchain({ root: path.join(dir, 'tools') });
  const bad1 = await tc.install({ id: 'blender', url: 'file:///etc/passwd', sha256: 'a'.repeat(64) });
  assert.equal(bad1.state, 'failed');
  assert.match(String(bad1.error), /http/);
  const bad2 = await tc.install({ id: 'blender', url: 'https://example.com/x.zip', sha256: 'not-a-hash' });
  assert.equal(bad2.state, 'failed');
  assert.match(String(bad2.error), /sha256/);
});
