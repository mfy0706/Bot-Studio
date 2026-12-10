// Token 用量统计与「模型还剩多少」。
// 用量是事实：每轮结束把适配器回报的 prompt/completion tokens 落一条；没有回报的驱动如实不记。
// 余额分两种，界面上必须分清：官方接口查到的（official）与本机按老板自填额度推算的（manual）。
import type { AgentUsageRow, DayUsageRow, ModelQuotaView, ModelUsageRow, Settings, UsageBucket, UsageOverview } from '../shared/types.js';
import type { Db } from './db.js';
import { newId } from '../shared/utils.js';
import { httpFetch } from './net.js';

/** 真的会回报 token 的驱动（其它 CLI 只有纯文本输出，拿不到用量） */
export const REPORTING_PROVIDERS = ['direct', 'claude-cli', 'codex-app-server', 'opencode', 'workbuddy', 'qwenwork'];

export interface UsageRecord {
  /** 稳定 id：同一轮重写，不重复计数 */
  id?: string;
  agentId: string;
  agentName: string;
  provider: string;
  model?: string;
  profileId?: string;
  threadId?: string;
  source?: 'turn' | 'compaction';
  inputTokens: number;
  outputTokens: number;
}

const int = (n: unknown): number => {
  const v = typeof n === 'number' ? n : Number(n);
  return Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
};

/** 落一条用量（token 都为 0 就不落，避免噪音） */
export function recordUsage(db: Db, r: UsageRecord): void {
  const input = int(r.inputTokens);
  const output = int(r.outputTokens);
  if (!input && !output) return;
  const id = r.id ?? newId('use');
  db.run(
    `INSERT INTO usage_events (id, at, agent_id, agent_name, provider, model, profile_id, thread_id, source, input_tokens, output_tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens,
       model = excluded.model, profile_id = excluded.profile_id, at = excluded.at`,
    id,
    new Date().toISOString(),
    r.agentId,
    r.agentName,
    r.provider,
    r.model ?? '',
    r.profileId ?? '',
    r.threadId ?? '',
    r.source ?? 'turn',
    input,
    output,
  );
}

const localDayStart = (d: Date): string => new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString();

export class UsageStore {
  constructor(
    private readonly db: Db,
    private readonly settings: () => Settings,
    private readonly save: (patch: Record<string, unknown>) => Settings,
  ) {}

  overview(days = 14): UsageOverview {
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
    const bucket = (where: string, ...params: Array<string | number>): UsageBucket => {
      const row = this.db.get<{ i: number | null; o: number | null; n: number }>(
        `SELECT SUM(input_tokens) AS i, SUM(output_tokens) AS o, COUNT(*) AS n FROM usage_events WHERE ${where}`,
        ...params,
      );
      return { inputTokens: Number(row?.i ?? 0), outputTokens: Number(row?.o ?? 0), turns: Number(row?.n ?? 0) };
    };

    const agentRows = this.db.all<{ agent_id: string; i: number | null; o: number | null; n: number }>(
      `SELECT agent_id, SUM(input_tokens) AS i, SUM(output_tokens) AS o, COUNT(*) AS n
       FROM usage_events GROUP BY agent_id ORDER BY (SUM(input_tokens) + SUM(output_tokens)) DESC LIMIT 200`,
    );
    const latest = new Map<string, { name: string; provider: string; model: string; at: string }>();
    for (const r of this.db.all<{ agent_id: string; agent_name: string; provider: string; model: string; at: string }>(
      `SELECT agent_id, agent_name, provider, model, MAX(at) AS at FROM usage_events GROUP BY agent_id`,
    )) {
      latest.set(r.agent_id, { name: r.agent_name, provider: r.provider, model: r.model, at: r.at });
    }
    const agents: AgentUsageRow[] = agentRows.map((r) => {
      const meta = latest.get(r.agent_id);
      return {
        agentId: r.agent_id,
        agentName: meta?.name ?? r.agent_id,
        provider: meta?.provider ?? '',
        model: meta?.model ?? '',
        lastAt: meta?.at,
        inputTokens: Number(r.i ?? 0),
        outputTokens: Number(r.o ?? 0),
        turns: Number(r.n ?? 0),
      };
    });

    const models: ModelUsageRow[] = this.db.all<{ provider: string; model: string; i: number | null; o: number | null; n: number }>(
      `SELECT provider, model, SUM(input_tokens) AS i, SUM(output_tokens) AS o, COUNT(*) AS n
       FROM usage_events GROUP BY provider, model ORDER BY (SUM(input_tokens) + SUM(output_tokens)) DESC LIMIT 50`,
    ).map((r) => ({ provider: r.provider, model: r.model || '（未记录）', inputTokens: Number(r.i ?? 0), outputTokens: Number(r.o ?? 0), turns: Number(r.n ?? 0) }));

    const dayRows: DayUsageRow[] = this.db.all<{ day: string; i: number | null; o: number | null; n: number }>(
      `SELECT date(at, 'localtime') AS day, SUM(input_tokens) AS i, SUM(output_tokens) AS o, COUNT(*) AS n
       FROM usage_events GROUP BY day ORDER BY day DESC LIMIT ?`,
      Math.max(1, Math.min(90, Math.round(days))),
    ).map((r) => ({ day: r.day, inputTokens: Number(r.i ?? 0), outputTokens: Number(r.o ?? 0), turns: Number(r.n ?? 0) })).reverse();

    return {
      total: bucket('1 = 1'),
      today: bucket('at >= ?', localDayStart(now)),
      month: bucket('at >= ?', monthStart),
      byAgent: agents,
      byModel: models,
      byDay: dayRows,
      reportingProviders: REPORTING_PROVIDERS,
    };
  }

  /** 每条内置接口的「已用 + 剩余」：官方余额能查就查，查不到就按老板填的额度推算（并标明） */
  async balances(): Promise<ModelQuotaView[]> {
    const s = this.settings();
    const usedByProfile = new Map<string, number>();
    for (const r of this.db.all<{ profile_id: string; n: number | null }>(
      `SELECT profile_id, SUM(input_tokens) + SUM(output_tokens) AS n FROM usage_events WHERE profile_id <> '' GROUP BY profile_id`,
    )) {
      usedByProfile.set(r.profile_id, Number(r.n ?? 0));
    }

    const views = await Promise.all(
      s.directProfiles.map(async (p): Promise<ModelQuotaView> => {
        const usedTokens = usedByProfile.get(p.id) ?? 0;
        const limit = s.usageQuotas?.[p.id];
        const base: ModelQuotaView = {
          profileId: p.id,
          name: p.name,
          model: p.model,
          kind: 'none',
          usedTokens,
          limitTokens: limit && limit > 0 ? limit : undefined,
        };
        if (!p.baseUrl) return base.limitTokens ? { ...base, kind: 'manual' } : { ...base, note: '这条接口还没填地址' };
        // 本机接口（Ollama / LM Studio）没有密钥，也就没有官方余额可查
        if (!p.apiKey) {
          return base.limitTokens
            ? { ...base, kind: 'manual' }
            : { ...base, kind: 'none', note: '本机接口没有官方余额，可以填「总额度」按本机用量推算' };
        }
        const official = await queryOfficialBalance(p.baseUrl, p.apiKey);
        if (official.balance !== undefined) {
          return { ...base, kind: 'official', currency: official.currency, balance: official.balance, note: official.note };
        }
        if (base.limitTokens) return { ...base, kind: 'manual' };
        return { ...base, kind: 'none', note: official.note ?? '这个接口查不到官方余额，可以在下面填「总额度」按本机用量推算' };
      }),
    );
    return views;
  }

  setQuota(profileId: string, tokens: number): void {
    const cur = this.settings();
    const next = { ...(cur.usageQuotas ?? {}) };
    const n = Number(tokens);
    if (Number.isFinite(n) && n > 0) next[profileId] = Math.round(n);
    else delete next[profileId];
    // SettingsStore 会校验并落库
    this.save({ usageQuotas: next });
  }
}

interface OfficialBalance {
  balance?: number;
  currency?: string;
  note?: string;
}

/** 按服务商主机名查官方余额；不认识的接口不发请求，如实说查不到 */
async function queryOfficialBalance(baseUrl: string, apiKey: string): Promise<OfficialBalance> {
  const base = baseUrl.replace(/\/+$/, '');
  let host: string;
  try {
    host = new URL(base).host.toLowerCase();
  } catch {
    return { note: '接口地址不是合法 URL，查不了余额' };
  }
  const num = (v: unknown): number | undefined => {
    const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
    return Number.isFinite(n) ? n : undefined;
  };
  const get = async (url: string): Promise<{ ok: boolean; status: number; json?: Record<string, unknown> }> => {
    const r = await httpFetch(url, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(8_000) });
    if (!r.ok) return { ok: false, status: r.status };
    try {
      return { ok: true, status: r.status, json: (await r.json()) as Record<string, unknown> };
    } catch {
      return { ok: false, status: r.status };
    }
  };

  try {
    // DeepSeek：/user/balance
    if (host.includes('deepseek')) {
      const r = await get(`${base}/user/balance`);
      const infos = (r.json?.balance_infos ?? []) as Array<{ currency?: string; total_balance?: string }>;
      const first = infos[0];
      const balance = num(first?.total_balance);
      if (balance !== undefined) return { balance, currency: first?.currency ?? 'CNY' };
      return { note: r.ok ? '接口没有返回余额' : `余额查询失败 HTTP ${r.status}` };
    }
    // Moonshot / Kimi：/users/me/balance
    if (host.includes('moonshot')) {
      const r = await get(`${base}/users/me/balance`);
      const data = (r.json?.data ?? {}) as { available_balance?: unknown };
      const balance = num(data.available_balance);
      if (balance !== undefined) return { balance, currency: 'CNY' };
      return { note: r.ok ? '接口没有返回余额' : `余额查询失败 HTTP ${r.status}` };
    }
    // 硅基流动：/user/info
    if (host.includes('siliconflow')) {
      const r = await get(`${base}/user/info`);
      const data = (r.json?.data ?? {}) as { totalBalance?: unknown; balance?: unknown };
      const balance = num(data.totalBalance ?? data.balance);
      if (balance !== undefined) return { balance, currency: 'CNY' };
      return { note: r.ok ? '接口没有返回余额' : `余额查询失败 HTTP ${r.status}` };
    }
    // OpenRouter：/api/v1/credits
    if (host.includes('openrouter')) {
      const origin = new URL(base).origin;
      const r = await get(`${origin}/api/v1/credits`);
      const data = (r.json?.data ?? {}) as { total_credits?: unknown; total_usage?: unknown };
      const total = num(data.total_credits);
      const used = num(data.total_usage) ?? 0;
      if (total !== undefined) return { balance: Math.round((total - used) * 100) / 100, currency: 'USD', note: `充值 ${total} - 已用 ${used}` };
      return { note: r.ok ? '接口没有返回余额' : `余额查询失败 HTTP ${r.status}` };
    }
    return { note: '这个接口没有公开的余额查询接口（只统计本机已用 tokens）' };
  } catch (e) {
    return { note: `余额查询失败：${(e as Error).message.slice(0, 120)}` };
  }
}
