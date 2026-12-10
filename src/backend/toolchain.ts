// 工具链依赖：插件清单里写 requires（比如 Blender 便携版），装完插件就把工具装到 <数据目录>/tools/。
// 为什么不在插件包里打包：Blender 便携 zip 近 400MB，市场包上限 5MB；所以清单只写「地址 + sha256」，
// 插件装好后由这里下载、校验、解压、复检，装好再把可执行文件路径交给 MCP / CLI 用。
// 安全：只走 http/https；大小与 sha256 必须对上（清单里写了才校验大小）；先解压到临时目录，成功后才换到正式目录。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import type { ToolRequirement, ToolStatusView } from '../shared/types.js';
import { httpFetch, fetchFailureText } from './net.js';

/** 下载超时：整体上限 + 连续没数据的空闲上限（400MB 的包给足时间，卡死也不会永远挂着） */
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;
const IDLE_TIMEOUT_MS = 120_000;

interface InstalledRecord {
  version: string;
  dir: string;
  exe?: string;
  sha256: string;
  installedAt: string;
}

export interface ToolchainOptions {
  /** <数据目录>/tools */
  root: string;
  log?: (s: string) => void;
  /** 状态变化（进度、装好、失败）时回调，界面据此刷新 */
  onChange?: () => void;
  /** 把清单里的相对地址（@market/）换成当前市场服务器地址 */
  resolveUrl?: (url: string) => string;
}

export class Toolchain {
  readonly root: string;
  /** 正在装的工具：id → 当前进度快照 */
  private readonly installing = new Map<string, ToolStatusView>();
  /** 同一工具同时只允许一个安装任务 */
  private readonly tasks = new Map<string, Promise<ToolStatusView>>();
  private readonly opts: ToolchainOptions;

  constructor(opts: ToolchainOptions) {
    this.opts = opts;
    this.root = opts.root;
    fs.mkdirSync(this.root, { recursive: true });
  }

  /** 工具装好后统一放这里的一层壳脚本，方便助手直接按名字调用（blender / uvx…） */
  get binDir(): string {
    return path.join(this.root, 'bin');
  }

  /** 每个工具的安装目录：<tools>/<id>/<version>/ */
  dirOf(req: ToolRequirement): string {
    return path.join(this.root, safeId(req.id), safeId(req.version || 'current'));
  }

  /** 已装好的可执行文件绝对路径；没装或没写 exe 就是 null */
  exePath(id: string): string | null {
    const rec = this.#records()[safeId(id)];
    if (!rec) return null;
    if (rec.exe) {
      const p = path.join(rec.dir, rec.exe);
      if (fs.existsSync(p)) return p;
    }
    if (!fs.existsSync(rec.dir)) return null;
    return rec.dir;
  }

  /** 给 MCP / CLI 用的环境变量：BOT_TOOL_BLENDER=<绝对路径>（只有装好的才注入） */
  envFor(reqs: ToolRequirement[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const r of reqs ?? []) {
      const p = r.url ? this.exePath(r.id) : this.#detect(r);
      if (!p) continue;
      out[`BOT_TOOL_${safeId(r.id).toUpperCase().replace(/[^\w]/g, '_')}`] = p;
      // 只检测型的工具通常还有自己的环境变量名（GHIDRA_INSTALL_DIR、REA_ADB_PATH…）
      if (r.envName) out[r.envName] = p;
    }
    return out;
  }

  /**
   * 只检测型依赖：在老板本机上找这个工具。
   * 顺序：清单里的候选路径 → 环境变量 → PATH 里的命令。找到就返回路径，找不到返回 null。
   */
  #detect(r: ToolRequirement): string | null {
    for (const raw of r.paths ?? []) {
      const p = expandPath(raw);
      if (p && (fs.existsSync(p) || which(p))) return p;
    }
    for (const name of r.envs ?? []) {
      const v = process.env[name];
      if (v && (fs.existsSync(v) || which(v))) return v;
    }
    for (const cmd of r.commands ?? []) {
      const hit = which(cmd);
      if (hit) return hit;
    }
    return null;
  }

  /** 清单里的依赖 → 本机状态（没装 / 装到一半 / 装好 / 失败） */
  status(reqs: ToolRequirement[]): ToolStatusView[] {
    const records = this.#records();
    return (reqs ?? []).map((r) => {
      const id = safeId(r.id);
      const base: ToolStatusView = {
        id,
        name: r.name || r.id,
        version: r.version || '',
        optional: Boolean(r.optional),
        note: r.note,
        // 没写 url = 只检测不下载，界面上不出现"下载安装"按钮
        manual: !r.url,
        state: 'missing',
      };
      const live = this.installing.get(id);
      if (live) return { ...base, ...live, state: 'installing' };
      if (!r.url) {
        const hit = this.#detect(r);
        return hit ? { ...base, state: 'ready', exe: hit } : base;
      }
      const rec = records[id];
      const exe = rec?.exe ? path.join(rec.dir, rec.exe) : '';
      if (rec && fs.existsSync(rec.dir) && (!exe || fs.existsSync(exe))) {
        return { ...base, state: 'ready', dir: rec.dir, exe: exe || undefined };
      }
      const failed = this.#failures.get(id);
      if (failed) return { ...base, state: 'failed', error: failed };
      return base;
    });
  }

  /** 安装（或重装）一个依赖。已装好直接返回当前状态；只检测型直接报错并给安装说明。 */
  install(req: ToolRequirement): Promise<ToolStatusView> {
    const id = safeId(req.id);
    const running = this.tasks.get(id);
    if (running) return running;
    const cur = this.status([req])[0];
    if (cur.state === 'ready') return Promise.resolve(cur);
    if (!req.url) {
      return Promise.resolve({
        ...cur,
        state: 'failed',
        error: `「${req.name || id}」需要你自己安装：${req.note || '插件不代下这个工具'}`,
      });
    }
    const task = this.#install(req)
      .catch((e) => {
        const msg = (e as Error).message;
        this.#failures.set(id, msg);
        this.opts.log?.(`[工具链] ${req.name || id} 安装失败：${msg}`);
        return { id, name: req.name || id, version: req.version || '', state: 'failed' as const, error: msg, optional: req.optional, note: req.note };
      })
      .finally(() => {
        this.installing.delete(id);
        this.tasks.delete(id);
        this.#emit();
      });
    this.tasks.set(id, task);
    return task;
  }

  async #install(req: ToolRequirement): Promise<ToolStatusView> {
    const id = safeId(req.id);
    const version = req.version || '';
    const label = `${req.name || id}${version ? ` ${version}` : ''}`;
    // 先把 @market/ 换成真实地址，再校验协议（清单里写的是相对市场服务器的路径）
    const raw = String(req.url ?? '').trim();
    const url = raw && this.opts.resolveUrl ? this.opts.resolveUrl(raw) : raw;
    if (!/^https?:\/\//i.test(url)) throw new Error(`依赖 ${id} 的下载地址不是 http/https：${url || '空'}`);
    if (!req.sha256 || !/^[0-9a-f]{64}$/i.test(req.sha256)) throw new Error(`依赖 ${id} 的 sha256 不合法（必须是 64 位十六进制）`);

    this.#failures.delete(id);
    const dir = this.dirOf(req);
    const dlRoot = path.join(this.root, '.download');
    fs.mkdirSync(dlRoot, { recursive: true });
    const zipFile = path.join(dlRoot, `${id}-${version || 'current'}.zip`);
    const tmpDir = path.join(this.root, `.tmp-${id}-${Date.now()}`);

    const view: ToolStatusView = { id, name: req.name || id, version, state: 'installing', optional: req.optional, note: req.note, received: 0, total: req.size };
    this.installing.set(id, view);
    this.#emit();
    this.opts.log?.(`[工具链] 开始安装 ${label}：${url}`);

    try {
      const got = await this.#download(url, zipFile, req, (received, total) => {
        const v = this.installing.get(id);
        if (!v) return;
        this.installing.set(id, { ...v, received, total });
        this.#emit();
      });
      if (typeof req.size === 'number' && req.size > 0 && got.bytes !== req.size) {
        throw new Error(`文件大小不符：清单写 ${req.size} 字节，实际 ${got.bytes} 字节（可能被替换过）`);
      }
      if (got.sha256.toLowerCase() !== req.sha256.toLowerCase()) {
        throw new Error(`sha256 校验失败，已丢弃（期望 ${req.sha256.slice(0, 12)}…，实际 ${got.sha256.slice(0, 12)}…）`);
      }

      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.mkdirSync(tmpDir, { recursive: true });
      await unzip(zipFile, tmpDir);
      flattenSingleDir(tmpDir);
      fs.rmSync(zipFile, { force: true });

      fs.mkdirSync(path.dirname(dir), { recursive: true });
      fs.rmSync(dir, { recursive: true, force: true });
      fs.renameSync(tmpDir, dir);

      if (req.exe) {
        const exe = path.join(dir, req.exe);
        if (!fs.existsSync(exe)) throw new Error(`解压后找不到 ${req.exe}（包结构可能变了）`);
        if (req.expect) {
          const out = (await runCapture(exe, ['--version'], 120_000)) ?? '';
          if (!out.includes(req.expect)) throw new Error(`复检失败：${req.exe} --version 输出里没有「${req.expect}」：${out.slice(0, 200)}`);
        }
        this.#writeShim(req, exe);
      }

      const records = this.#records();
      records[id] = { version, dir, exe: req.exe, sha256: req.sha256.toLowerCase(), installedAt: new Date().toISOString() };
      fs.writeFileSync(path.join(this.root, 'installed.json'), JSON.stringify(records, null, 2) + '\n');
      this.opts.log?.(`[工具链] ${label} 装好了 → ${dir}`);
      return { id, name: req.name || id, version, state: 'ready', dir, exe: req.exe ? path.join(dir, req.exe) : undefined, optional: req.optional, note: req.note };
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  async #download(
    url: string,
    dest: string,
    req: ToolRequirement,
    onProgress: (received: number, total: number) => void,
  ): Promise<{ bytes: number; sha256: string }> {
    const ac = new AbortController();
    const hard = setTimeout(() => ac.abort(), DOWNLOAD_TIMEOUT_MS);
    let idle = setTimeout(() => ac.abort(), IDLE_TIMEOUT_MS);
    try {
      const res = await httpFetch(url, { signal: ac.signal, redirect: 'follow' }).catch((e) => {
        throw new Error(`下载失败：${fetchFailureText(e)}（${url}）`);
      });
      if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}：${url}`);
      if (!res.body) throw new Error('下载失败：响应没有内容');
      const total = Number(res.headers.get('content-length') ?? 0) || req.size || 0;
      const out = fs.createWriteStream(dest);
      const hash = crypto.createHash('sha256');
      let received = 0;
      let lastEmit = 0;
      try {
        for await (const chunk of Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0])) {
          const buf = Buffer.from(chunk as Uint8Array);
          received += buf.length;
          hash.update(buf);
          if (!out.write(buf)) await once(out, 'drain');
          clearTimeout(idle);
          idle = setTimeout(() => ac.abort(), IDLE_TIMEOUT_MS);
          const now = Date.now();
          if (now - lastEmit > 400) {
            lastEmit = now;
            onProgress(received, total);
          }
        }
        out.end();
        await once(out, 'finish');
      } catch (e) {
        out.destroy();
        if ((e as Error).name === 'AbortError') throw new Error(`下载超时（连续 ${IDLE_TIMEOUT_MS / 1000}s 没有数据）：${url}`);
        throw e;
      }
      onProgress(received, total || received);
      return { bytes: received, sha256: hash.digest('hex') };
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw new Error(`下载超时：${url}`);
      throw e;
    } finally {
      clearTimeout(hard);
      clearTimeout(idle);
    }
  }

  /** 在 <tools>/bin 下写一层调用壳，助手直接敲 blender / uvx 就能用（不用记绝对路径） */
  #writeShim(req: ToolRequirement, exe: string): void {
    fs.mkdirSync(this.binDir, { recursive: true });
    const siblings = path.dirname(exe);
    const map = req.shims && Object.keys(req.shims).length ? req.shims : { [safeId(req.id)]: path.basename(exe) };
    for (const [name, rel] of Object.entries(map)) {
      const target = path.join(siblings, rel);
      if (!fs.existsSync(target)) continue;
      const cmdName = safeId(name);
      if (process.platform === 'win32') {
        fs.writeFileSync(path.join(this.binDir, `${cmdName}.cmd`), `@"${target}" %*\r\n`);
      } else {
        const file = path.join(this.binDir, cmdName);
        fs.writeFileSync(file, `#!/bin/sh\nexec "${target}" "$@"\n`);
        fs.chmodSync(file, 0o755);
      }
    }
  }

  /** 已安装记录：<tools>/installed.json */
  #records(): Record<string, InstalledRecord> {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.root, 'installed.json'), 'utf8')) as Record<string, InstalledRecord>;
    } catch {
      return {};
    }
  }

  /** 失败原因只在本次会话记住（重启后重试一次，不留死状态） */
  #failures = new Map<string, string>();

  #emit(): void {
    try {
      this.opts.onChange?.();
    } catch {
      // 界面刷新失败不影响安装
    }
  }
}

/** 解压 zip：Windows 10+ 自带 bsdtar（比 Expand-Archive 快很多），失败再退回 PowerShell */
async function unzip(zipFile: string, dest: string): Promise<void> {
  const viaTar = await runCapture('tar', ['-xf', zipFile, '-C', dest], 20 * 60_000, true);
  if (viaTar !== null) return;
  if (process.platform === 'win32') {
    const cmd = `Expand-Archive -LiteralPath '${zipFile.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`;
    try {
      await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', cmd], 30 * 60_000);
      return;
    } catch (e) {
      throw new Error(`解压失败：${(e as Error).message}`);
    }
  }
  throw new Error('解压失败：本机没有可用的 tar');
}

/** zip 里通常套一层 blender-x.y.z-xxx/，把里面的东西提上来，装完目录结构才好认 */
function flattenSingleDir(dir: string): void {
  const entries = fs.readdirSync(dir);
  if (entries.length !== 1) return;
  const inner = path.join(dir, entries[0]);
  if (!fs.statSync(inner).isDirectory()) return;
  for (const name of fs.readdirSync(inner)) fs.renameSync(path.join(inner, name), path.join(dir, name));
  fs.rmdirSync(inner);
}

function safeId(s: string): string {
  const v = String(s ?? '').trim();
  if (!/^[\w.-]+$/.test(v)) throw new Error(`工具 id / 版本不合法：${v || '空'}`);
  return v;
}

/** 在 PATH 里找命令（Windows 会按 PATHEXT 试 .exe/.cmd/.bat） */
function which(cmd: string): string | null {
  const raw = String(cmd ?? '').trim();
  if (!raw) return null;
  if (/[\\/]/.test(raw)) return fs.existsSync(raw) ? raw : null;
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean) : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, `${raw}${ext}`);
      if (fs.existsSync(p)) return p;
    }
    const bare = path.join(dir, raw);
    if (fs.existsSync(bare)) return bare;
  }
  return null;
}

/** 清单里的路径可能带 %VAR% 或 ~，展开成本机真实路径 */
function expandPath(p: string): string {
  let s = String(p ?? '').trim();
  if (!s) return '';
  s = s.replace(/%([^%]+)%/g, (m, k: string) => process.env[k] ?? m);
  if (s.startsWith('~')) s = path.join(os.homedir(), s.slice(1));
  return s;
}

/** 跑命令并取输出（stdout+stderr）；返回 null 表示命令本身没跑起来（交给调用方兜底） */
function runCapture(cmd: string, args: string[], timeoutMs: number, nullOnMissing = false): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let p;
    try {
      p = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      if (nullOnMissing) return resolve(null);
      return reject(new Error(`启动 ${cmd} 失败：${(e as Error).message}`));
    }
    let out = '';
    const timer = setTimeout(() => {
      try {
        p.kill();
      } catch {
        // 已经退出
      }
      if (nullOnMissing) resolve(null);
      else reject(new Error(`${cmd} 超时（${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);
    p.stdout?.on('data', (d: Buffer) => (out += d.toString()));
    p.stderr?.on('data', (d: Buffer) => (out += d.toString()));
    p.once('error', (e) => {
      clearTimeout(timer);
      if (nullOnMissing) resolve(null);
      else reject(new Error(`启动 ${cmd} 失败：${e.message}`));
    });
    p.once('close', (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve(out);
      if (nullOnMissing) return resolve(null);
      reject(new Error(`${cmd} 退出码 ${code}：${out.slice(-300)}`));
    });
  });
}

/** 跑命令，非 0 抛错 */
async function run(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  const out = await runCapture(cmd, args, timeoutMs, false);
  return out ?? '';
}
