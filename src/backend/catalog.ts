// 模型目录与登录状态：每个驱动"装没装、登录没、能用哪些模型"。探测不到就如实说探测不到，不猜。
import type { ProviderStatus } from '../shared/types.js';
import type { Settings } from '../shared/types.js';
import type { CatalogEntry } from './catalogTypes.js';
import { PROVIDER_ORDER } from '../shared/providers.js';
import { authHeaders } from './openaiCompat.js';
import { httpFetch, fetchFailureText } from './net.js';
import { detectLocalServers } from './localModels.js';

export interface CatalogDeps {
  settings: () => Settings;
  providers: Record<string, CatalogEntry>;
}

export class Catalog {
  /** 展示顺序：老板最可能用的排前面 */
  static ORDER = PROVIDER_ORDER;

  /** 20 秒内的结果复用：创建助手页和设置页各拉一次时，不用把 21 个 CLI 都问两遍 */
  private cache: { at: number; rows: ProviderStatus[] } | null = null;

  constructor(private readonly deps: CatalogDeps) {}

  async status(force = false): Promise<ProviderStatus[]> {
    if (!force && this.cache && Date.now() - this.cache.at < 20_000) return this.cache.rows;
    const s = this.deps.settings();
    // 分小批并行：一次起 21 个 CLI 会把启动拖慢甚至互相挤失败（qoderclicn 就踩过），每批 6 个
    const batchSize = 6;
    const batches: string[][] = [];
    for (let i = 0; i < Catalog.ORDER.length; i += batchSize) batches.push(Catalog.ORDER.slice(i, i + batchSize));
    const rows: Array<ProviderStatus | null> = [];
    for (const batch of batches) {
      rows.push(...(await Promise.all(
        batch.map(async (id) => {
        const p = this.deps.providers[id];
        if (!p) return null;
        // 行的 id 必须用登记表里的 id：local 复用 direct 那套驱动，p.id 会报成 direct，界面就找不到这一行
        const row: ProviderStatus = { id: id as ProviderStatus['id'], installed: false, login: 'unknown', models: [] };
        if (id === 'local') {
          // 本机 / 局域网上的 Ollama、LM Studio：扫 11434 / 1234 与已填的其他地址，有模型就算能用；不需要密钥
          try {
            const found = await detectLocalServers(s.modelServers ?? []);
            const up = found.filter((r) => r.reachable && r.models.length > 0);
            row.installed = up.length > 0;
            row.reason = up.length ? undefined : '没发现模型服务（确认 Ollama / LM Studio 开着；不在本机就把地址填到「其他模型服务器」或下面这一栏）';
            row.login = up.length ? 'ok' : 'required';
            row.loginDetail = up.length ? '不需要密钥' : undefined;
            row.models = up.flatMap((r) => r.models).map((m) => ({ id: m }));
            row.modelsReason = up.length ? undefined : '没有可用的模型';
          } catch (e) {
            row.reason = `扫描模型服务出错：${(e as Error).message.slice(0, 120)}`;
          }
          return row;
        }
        try {
          const probe = await p.probe();
          row.installed = probe.available;
          row.reason = probe.reason;
          if ((probe.available || id === 'trae') && typeof p.status === 'function') {
            // 模型列表要启动 CLI，可能十几秒：给 30 秒上限（WorkBuddy 登录探测要发一次小请求），超时就如实标出来，别让界面一直"探测中"
            const st = await Promise.race([
              p.status(force),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 30_000)),
            ]);
            if (st) {
              row.login = st.login;
              row.loginDetail = st.detail;
              row.version = st.version;
              row.models = st.models ?? [];
              row.modelsReason = st.modelsReason;
            } else {
              row.login = 'unknown';
              row.loginDetail = '模型/登录状态探测超时';
              row.modelsReason = '探测超时（CLI 响应太慢）';
            }
          }
        } catch (e) {
          row.reason = `探测出错：${(e as Error).message.slice(0, 160)}`;
        }
        if (id === 'direct') {
          const configured = Boolean(s.directBaseUrl && s.directModel);
          row.installed = configured;
          row.reason = configured ? undefined : '未配置接口地址 / 模型（本机 Ollama 这类服务不用密钥）';
          row.login = configured ? 'ok' : 'required';
          row.loginDetail = configured ? (s.directApiKey ? '已配置密钥' : '本机接口（无密钥）') : undefined;
          if (configured) {
            try {
              const r = await httpFetch(`${s.directBaseUrl.replace(/\/$/, '')}/models`, { headers: authHeaders(s.directApiKey), signal: AbortSignal.timeout(8_000) });
              if (!r.ok) throw new Error(`HTTP ${r.status}`);
              const j = (await r.json()) as { data?: Array<{ id: string }> };
              row.models = (j.data ?? []).map((m) => ({ id: m.id, isDefault: m.id === s.directModel }));
            } catch (e) {
              row.modelsReason = `模型列表拿不到：${fetchFailureText(e)}`;
            }
          }
        }
        return row;
        }),
      )));
    }
    const out = rows.filter((r): r is ProviderStatus => r !== null);
    this.cache = { at: Date.now(), rows: out };
    return out;
  }
}
