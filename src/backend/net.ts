// 出网统一入口：代理、超时、错误翻译。
// 为什么需要：Electron 主进程用的是 Node 自带的 fetch（undici），它只认环境变量代理，
// 不读 Windows「系统代理」设置。客户开 v2rayN / Clash 的系统代理模式时，浏览器能开接口，
// 我们直连就是 fetch failed。这里把系统代理解析出来交给 ProxyAgent。
// 规矩：本机与内网地址永远直连；解析不出代理就直连，不猜、不假装。
import { fetch as undiciFetch, ProxyAgent } from 'undici';

type ProxyMode = 'system' | 'off' | 'custom';

let mode: ProxyMode = 'system';
let customUrl = '';

export function configureNet(c: { mode?: ProxyMode; url?: string }) {
  mode = c.mode ?? 'system';
  customUrl = (c.url ?? '').trim();
}

/** 本机 / 内网：一律直连，别让 Ollama 走代理 */
const BYPASS = [
  /^localhost$/i,
  /^127(\.\d+){3}$/,
  /^\[?::1\]?$/,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^\[?fe80:/i,
];

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export function isBypassed(url: string): boolean {
  const h = hostOf(url);
  if (!h) return true;
  return BYPASS.some((re) => re.test(h));
}

const agents = new Map<string, ProxyAgent>();

function agentFor(proxyUrl: string): ProxyAgent {
  const had = agents.get(proxyUrl);
  if (had) return had;
  const made = new ProxyAgent(proxyUrl);
  agents.set(proxyUrl, made);
  return made;
}

let electronSession: unknown = undefined;

/** 问 Electron 要系统代理（支持 PAC）；不在 Electron 里就返回 null */
async function resolveSystemProxy(target: string): Promise<string | null> {
  if (electronSession === undefined) {
    try {
      const mod = (await import('electron')) as unknown as { session?: { defaultSession?: { resolveProxy?: (u: string) => Promise<string> } } };
      electronSession = mod?.session?.defaultSession ?? null;
    } catch {
      electronSession = null;
    }
  }
  const s = electronSession as { resolveProxy?: (u: string) => Promise<string> } | null;
  if (!s?.resolveProxy) return null;
  try {
    const r = await s.resolveProxy(target);
    if (!r || /^DIRECT/i.test(r.trim())) return null;
    // 形如 "PROXY 127.0.0.1:10808; DIRECT"；SOCKS 也一并认
    const m = /\b(PROXY|HTTPS|SOCKS5?|SOCKS4)\s+([^\s;]+)/i.exec(r);
    if (!m) return null;
    const scheme = m[1].toUpperCase().startsWith('SOCKS') ? 'socks' : 'http';
    const addr = m[2];
    if (/^https?:\/\//i.test(addr) || /^socks/i.test(addr)) return addr;
    return `${scheme}://${addr}`;
  } catch {
    return null;
  }
}

async function proxyFor(url: string): Promise<string | null> {
  if (mode === 'off') return null;
  if (isBypassed(url)) return null;
  if (mode === 'custom') return customUrl || null;
  return resolveSystemProxy(url);
}

/** 带代理的 fetch：没代理时就是原生 fetch，行为不变 */
export async function httpFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const proxy = await proxyFor(url);
  if (!proxy) return fetch(url, init);
  const r = await undiciFetch(url, { ...(init as object), dispatcher: agentFor(proxy) } as never);
  return r as unknown as Response;
}

/** 把 fetch 的底层原因翻成人话（原来只显示 fetch failed，等于什么都看不出） */
export function fetchFailureText(e: unknown): string {
  const err = e as { message?: string; code?: string; cause?: { code?: string; message?: string } };
  const code = err?.cause?.code ?? err?.code ?? '';
  const map: Record<string, string> = {
    ENOTFOUND: '域名解析不了（DNS 查不到，先确认地址没写错）',
    EAI_AGAIN: 'DNS 暂时解析不了（网络或 DNS 抖动）',
    ECONNREFUSED: '对方拒绝连接（服务没起、地址或端口不对）',
    ECONNRESET: '连接被中途掐断（代理、防火墙或对方网关断的）',
    ETIMEDOUT: '连接超时（网络不通或对方没响应）',
    UND_ERR_CONNECT_TIMEOUT: '连不上（超时都没能建立连接：可能被墙、系统代理没走、或对方不可达）',
    UND_ERR_SOCKET: '连接被对方关掉了',
    UND_ERR_HEADERS_TIMEOUT: '等响应头超时',
    UND_ERR_BODY_TIMEOUT: '收响应体超时',
    CERT_HAS_EXPIRED: '对方证书过期',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: '证书链验不过（常见于公司网络的中间人证书或自签证书）',
    DEPTH_ZERO_SELF_SIGNED_CERT: '自签证书（对方用的是自签，系统不认）',
    ERR_TLS_CERT_ALTNAME_INVALID: '证书域名对不上',
    ERR_INVALID_URL: '接口地址不合法',
  };
  if (map[code]) return `${map[code]}（${code}）`;
  const m = err?.cause?.message || err?.message || '';
  return code ? `${m}（${code}）`.trim() : m || '未知网络错误';
}

export interface TurnTimeouts {
  signal: AbortSignal;
  /** 每收到一点新内容就调一次：重置"空闲"计时 */
  poke: () => void;
  /** 被哪条超时掐断的（给用户看的原因） */
  reason: () => string;
  dispose: () => void;
}

/**
 * 两层超时：idleMs 内没有任何新内容才判定卡死；totalMs 是兜底总时长。
 * 原来只有一个 600 秒总时长，长输出会被活活砍掉。
 */
export function withModelTimeouts(outer: AbortSignal, idleMs: number, totalMs: number): TurnTimeouts {
  const ac = new AbortController();
  let why = '';
  const kill = (text: string) => {
    if (ac.signal.aborted) return;
    why = text;
    ac.abort(new Error(text));
  };
  const idleSec = Math.max(1, Math.round(idleMs / 1000));
  const totalText = totalMs >= 60_000 ? `${Math.round(totalMs / 60_000)} 分钟` : `${Math.max(1, Math.round(totalMs / 1000))} 秒`;
  const onOuter = () => kill('这一轮被中断');
  if (outer.aborted) kill('这一轮被中断');
  else outer.addEventListener('abort', onOuter, { once: true });

  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const poke = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (ac.signal.aborted) return;
    idleTimer = setTimeout(() => kill(`模型 ${idleSec} 秒没有新内容，判定卡死，已中断`), idleMs);
  };
  const totalTimer = setTimeout(() => kill(`模型调用超过 ${totalText}，已中断`), totalMs);
  poke();

  return {
    signal: ac.signal,
    poke,
    reason: () => why,
    dispose: () => {
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(totalTimer);
      outer.removeEventListener('abort', onOuter);
    },
  };
}
