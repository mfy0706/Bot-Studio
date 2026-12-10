// 本机模型服务探测：Ollama(11434) / LM Studio(1234) + 老板自己填的地址。
// 只发 GET /v1/models，连不上就如实写连不上，不猜。
import type { LocalModelServer } from '../shared/types.js';
import { httpFetch } from './net.js';

const DEFAULTS: Array<{ kind: LocalModelServer['kind']; url: string }> = [
  { kind: 'ollama', url: 'http://127.0.0.1:11434/v1' },
  { kind: 'lmstudio', url: 'http://127.0.0.1:1234/v1' },
];

async function probe(url: string): Promise<{ models: string[]; error?: string }> {
  try {
    const r = await httpFetch(`${url.replace(/\/$/, '')}/models`, { signal: AbortSignal.timeout(1_500) });
    if (!r.ok) return { models: [], error: `HTTP ${r.status}` };
    const j = (await r.json()) as { data?: Array<{ id?: string }> };
    return { models: (j.data ?? []).map((m) => String(m.id ?? '')).filter(Boolean) };
  } catch (e) {
    return { models: [], error: (e as Error).message.slice(0, 120) };
  }
}

export async function detectLocalServers(extraUrls: string[]): Promise<LocalModelServer[]> {
  const seen = new Set<string>();
  const targets = [
    ...DEFAULTS,
    ...extraUrls.map((u) => ({ kind: 'other' as const, url: u })),
  ].filter((t) => (seen.has(t.url) ? false : (seen.add(t.url), true)));

  const rows = await Promise.all(
    targets.map(async (t): Promise<LocalModelServer> => {
      const r = await probe(t.url);
      return { kind: t.kind, url: t.url, reachable: !r.error, models: r.models, error: r.error };
    }),
  );
  return rows;
}