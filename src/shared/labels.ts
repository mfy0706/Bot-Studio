// 无 Node 依赖的常量与校验：渲染进程、preload、后端都能用。
import type { AccessLevel, ProviderId } from './types.js';
import { PROVIDERS } from './providers.js';

export const ACCESS_LABELS: Record<AccessLevel, string> = { workspace: '仅工作区', ask: '先询问', full: '全权' };

export const PROVIDER_LABELS: Record<ProviderId, string> = Object.fromEntries(
  PROVIDERS.map((p) => [p.id, p.name]),
) as Record<ProviderId, string>;

/** 可以在界面里选作驱动的：只列运行已接入的，避免选到"只登记、不能跑"的 */
export const SELECTABLE_PROVIDERS: ProviderId[] = PROVIDERS
  .filter((p) => p.runImplemented && !p.unusable)
  .map((p) => p.id);

const KNOWN = new Set<string>(PROVIDERS.map((p) => p.id));

export function isAccessLevel(v: unknown): v is AccessLevel {
  return v === 'workspace' || v === 'ask' || v === 'full';
}
export function isProviderId(v: unknown): v is ProviderId {
  return typeof v === 'string' && KNOWN.has(v);
}

/** 渲染进程与自动化 API 送来的对象只做"形状"校验，不信任何字段的内容。 */
export function asString(v: unknown, max = 100_000): string {
  if (typeof v !== 'string') throw new Error('expected string');
  if (v.length > max) throw new Error(`string too long (> ${max})`);
  return v;
}
export function asOptionalString(v: unknown, max = 100_000): string | undefined {
  if (v === undefined || v === null) return undefined;
  return asString(v, max);
}
export function asStringArray(v: unknown, max = 64): string[] {
  if (!Array.isArray(v) || v.length > max) throw new Error('expected string array');
  return v.map((x) => asString(x, 4_000));
}