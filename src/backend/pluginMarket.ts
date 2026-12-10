// 插件市场（客户端）：只读远端索引；老板点"安装"时才下载插件包到本地。
//   GET <base>/index.json                      → { version, plugins: [...] }
//   GET <base>/packages/<file>.bundle.json     → { id, version, files: [{ path, content, encoding? }] }
// 安全：只走 http/https；下载限 5MB；必须校验 sha256 与大小；落盘前逐条校验路径（禁止绝对路径与 ..）；
//      先写临时目录、校验通过后再改名，失败不留半成品。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { MarketEntry, MarketIndex, MarketPlugin, PluginView } from '../shared/types.js';
import type { Plugins } from './plugins.js';
import { httpFetch } from './net.js';

const MAX_BUNDLE_BYTES = 5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;

/**
 * 官方插件市场：自建服务器（只占用 8787，独立服务 botstudio-market）。
 * 客户端不填地址时默认走这里——客户装完就能看到市场；老板要换地址在设置里覆盖即可。
 * 服务器代码见 server/plugin-market，发布脚本见 scripts/publish-market.mjs。
 */
export const OFFICIAL_MARKET_URL = 'http://43.139.206.9:8787';

interface BundleFile {
  path: string;
  content: string;
  /** 默认 utf8；二进制用 base64 */
  encoding?: 'utf8' | 'base64';
}

interface PluginBundle {
  id: string;
  version: string;
  files: BundleFile[];
}

export interface PluginMarketDeps {
  baseUrl: () => string;
  plugins: Plugins;
  userRoot: string;
  trashRoot: string;
  log?: (s: string) => void;
}

export class PluginMarket {
  constructor(private readonly deps: PluginMarketDeps) {}

  #base(): string {
    const u = this.deps.baseUrl().trim().replace(/\/+$/, '');
    if (!u) throw new Error('没有配置插件市场地址（设置 → 插件市场）');
    if (!/^https?:\/\//i.test(u)) throw new Error(`插件市场地址必须是 http/https：${u}`);
    return u;
  }

  async #fetch(url: string): Promise<Buffer> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await httpFetch(url, { signal: ac.signal, redirect: 'follow' });
      if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}：${url}`);
      const len = Number(res.headers.get('content-length') ?? 0);
      if (len > MAX_BUNDLE_BYTES) throw new Error(`文件过大（${len} 字节，上限 ${MAX_BUNDLE_BYTES}）`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_BUNDLE_BYTES) throw new Error(`文件过大（${buf.length} 字节，上限 ${MAX_BUNDLE_BYTES}）`);
      return buf;
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw new Error(`连接超时（${FETCH_TIMEOUT_MS / 1000}s）：${url}`);
      throw e instanceof Error ? e : new Error(String(e));
    } finally {
      clearTimeout(timer);
    }
  }

  async index(): Promise<MarketIndex> {
    const buf = await this.#fetch(`${this.#base()}/index.json`);
    let idx: MarketIndex;
    try {
      idx = JSON.parse(buf.toString('utf8')) as MarketIndex;
    } catch {
      throw new Error('索引不是合法 JSON');
    }
    if (!idx || !Array.isArray(idx.plugins)) throw new Error('索引格式不对：缺少 plugins 数组');
    return idx;
  }

  /** 市场列表：标注本地是否已装、是否可更新。只看索引，不下载插件内容。
   *  installed 只看"用户目录里装过没有"——内置插件不算已安装，否则市场永远显示"已安装"、点不了。 */
  async list(): Promise<MarketEntry[]> {
    const idx = await this.index();
    const local = new Map(this.deps.plugins.list().filter((p) => p.source === 'user').map((p) => [p.id, p]));
    return idx.plugins
      .filter((p): p is MarketPlugin => Boolean(p && p.id && p.version && p.download))
      .map((p) => {
        const cur = local.get(p.id);
        return {
          ...p,
          installed: Boolean(cur),
          installedVersion: cur?.version,
          updateAvailable: Boolean(cur && cur.version !== p.version),
        };
      });
  }

  /** 安装（或更新）一个插件：下载 → 校验 → 安全落盘。返回安装后的插件视图。 */
  async install(id: string): Promise<PluginView> {
    const idx = await this.index();
    const entry = idx.plugins.find((p) => p.id === id);
    if (!entry) throw new Error(`市场里没有这个插件：${id}`);

    const url = new URL(entry.download, `${this.#base()}/`).href;
    const buf = await this.#fetch(url);

    if (typeof entry.size === 'number' && buf.length !== entry.size) {
      throw new Error(`包大小不符：期望 ${entry.size} 字节，实际 ${buf.length} 字节（可能被改动）`);
    }
    const digest = crypto.createHash('sha256').update(buf).digest('hex');
    if (!entry.sha256 || digest !== entry.sha256.toLowerCase()) {
      throw new Error(`sha256 校验失败，拒绝安装（期望 ${entry.sha256 || '未提供'}，实际 ${digest}）`);
    }

    let bundle: PluginBundle;
    try {
      bundle = JSON.parse(buf.toString('utf8')) as PluginBundle;
    } catch {
      throw new Error('插件包不是合法 JSON');
    }
    if (bundle.id !== id) throw new Error(`插件包 id（${bundle.id}）与请求（${id}）不一致`);
    if (!bundle.version || !Array.isArray(bundle.files) || bundle.files.length === 0) throw new Error('插件包缺少 version 或 files');
    if (bundle.files.length > 500) throw new Error('插件包文件数过多');

    const dest = path.join(this.deps.userRoot, id);
    const tmp = path.join(this.deps.userRoot, `.tmp-${id}-${Date.now()}`);
    fs.mkdirSync(tmp, { recursive: true });
    try {
      for (const f of bundle.files) {
        const rel = safeRel(f.path);
        const target = path.join(tmp, rel);
        if (!target.startsWith(tmp + path.sep)) throw new Error(`非法路径：${f.path}`);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, f.encoding === 'base64' ? Buffer.from(f.content, 'base64') : f.content, 'utf8');
      }
      // 清单必须存在且 id 对得上，否则不认
      const mfFile = path.join(tmp, 'plugin.json');
      if (!fs.existsSync(mfFile)) throw new Error('插件包缺少 plugin.json');
      const mf = JSON.parse(fs.readFileSync(mfFile, 'utf8')) as { id?: string; name?: string };
      if (mf.id !== id) throw new Error(`plugin.json 里的 id（${mf.id ?? '空'}）与市场条目（${id}）不一致`);
      if (!mf.name) throw new Error('plugin.json 缺少 name');

      if (fs.existsSync(dest)) {
        // 更新：旧目录挪到回收区（不直接删），保留可回滚
        fs.mkdirSync(this.deps.trashRoot, { recursive: true });
        fs.renameSync(dest, path.join(this.deps.trashRoot, `${id}-${Date.now()}`));
      }
      fs.renameSync(tmp, dest);
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw e;
    }

    this.deps.plugins.forget(id);
    const view = this.deps.plugins.get(id);
    if (!view) throw new Error('安装完成但读不到插件清单（可能清单损坏）');
    this.deps.log?.(`[插件] 已安装 ${view.id} v${view.version}（来源：市场）`);
    return view;
  }
}

/** 只允许相对路径，且不能跳出目录 */
function safeRel(p: string): string {
  const raw = String(p ?? '').trim();
  if (!raw) throw new Error('插件包里有空路径');
  if (raw.includes('\0')) throw new Error('路径含非法字符');
  if (/^[a-zA-Z]:/.test(raw) || raw.startsWith('/') || raw.startsWith('\\')) throw new Error(`不允许绝对路径：${raw}`);
  const parts = raw.replace(/\\/g, '/').split('/');
  if (parts.some((x) => x === '..')) throw new Error(`不允许路径穿越：${raw}`);
  if (parts.some((x) => x === '' || x === '.')) throw new Error(`路径不规整：${raw}`);
  return parts.join(path.sep);
}