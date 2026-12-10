// ACP 注册表：官方 https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json
// 只取能跑的信息（npx 包名 + 参数），二进制/uvx 的先跳过并注明——不在这一版支持。
import type { AcpAgent } from '../shared/types.js';
import { httpFetch } from './net.js';

const REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';
const TTL_MS = 10 * 60_000;

let cache: { at: number; rows: AcpAgent[] } | null = null;

interface RawAgent {
  id?: string;
  name?: string;
  version?: string;
  description?: string;
  website?: string;
  distribution?: { npx?: { package?: string; args?: string[] } };
}

export async function listAcpAgents(force = false): Promise<AcpAgent[]> {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache.rows;
  const res = await httpFetch(REGISTRY_URL, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`注册表拉不下来：HTTP ${res.status}`);
  const json = (await res.json()) as { agents?: RawAgent[] };
  const rows: AcpAgent[] = [];
  for (const a of json.agents ?? []) {
    const pkg = a.distribution?.npx?.package;
    if (!a.id || !a.name || !pkg) continue;
    const args = (a.distribution?.npx?.args ?? []).filter((x) => typeof x === 'string' && !x.includes('\n'));
    rows.push({
      id: a.id,
      name: a.name,
      version: String(a.version ?? ''),
      description: String(a.description ?? ''),
      website: a.website,
      command: ['npx', '-y', pkg, ...args].join(' '),
    });
  }
  rows.sort((x, y) => x.name.localeCompare(y.name));
  cache = { at: Date.now(), rows };
  return rows;
}