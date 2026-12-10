// 联网检索：给助手在开发 / 建技能前找可复用的开源方案与资料。
// 原则：只读、不执行；结果如实返回，失败不编造。GitHub 无 token 也能用（有速率限制）。
import { httpFetch } from './net.js';

export interface GithubRepoHit {
  fullName: string;
  url: string;
  stars: number;
  language?: string;
  license?: string;
  description?: string;
  updatedAt?: string;
}

const UA = 'Bot-Studio';

/** 允许抓取的公网地址；挡住本机/内网，避免被当成探测内网服务的工具 */
function assertPublicUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('地址不合法');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只支持 http/https 地址');
  const host = u.hostname.toLowerCase();
  const blocked =
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (blocked) throw new Error('不允许访问本机或内网地址');
  return u;
}

/** GitHub 仓库检索（按 star 排序）。query 支持 GitHub 搜索语法，如 `topic:game-engine tower defense` */
export async function githubSearch(query: string, limit = 5, token?: string): Promise<GithubRepoHit[]> {
  const q = query.trim();
  if (!q) throw new Error('检索关键词不能为空');
  const n = Math.min(10, Math.max(1, Math.floor(limit) || 5));
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=${n}`;
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json', 'User-Agent': UA };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await httpFetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    if (res.status === 403 || res.status === 429) throw new Error('GitHub 检索被限流（匿名额度用完），稍后再试或在环境变量配置 GITHUB_TOKEN');
    throw new Error(`GitHub 检索失败 HTTP ${res.status}`);
  }
  const j = (await res.json()) as { items?: Array<Record<string, unknown>> };
  return (j.items ?? []).map((it) => ({
    fullName: String(it.full_name ?? ''),
    url: String(it.html_url ?? ''),
    stars: Number(it.stargazers_count ?? 0),
    language: it.language ? String(it.language) : undefined,
    license: (it.license as { spdx_id?: string } | null)?.spdx_id ?? undefined,
    description: it.description ? String(it.description) : undefined,
    updatedAt: it.updated_at ? String(it.updated_at) : undefined,
  }));
}

/** 抓取一个网页 / raw 文件的可读文本（去掉脚本样式与标签），超长截断 */
export async function fetchReadableText(url: string, maxChars = 12_000): Promise<string> {
  const u = assertPublicUrl(url);
  const res = await httpFetch(u.toString(), { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`抓取失败 HTTP ${res.status}`);
  const type = (res.headers.get('content-type') ?? '').toLowerCase();
  const raw = await res.text();
  const limit = Math.min(40_000, Math.max(1_000, Math.floor(maxChars) || 12_000));
  if (!/html|xml/.test(type)) return raw.slice(0, limit);
  const text = raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, limit);
}
