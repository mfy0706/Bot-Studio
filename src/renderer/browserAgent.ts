// 浏览器执行器（渲染进程）：把助手的浏览器工具落成对 <webview> 的真实操作。
// 约定：快照给元素打 data-bot="N"，模型用 N 或 CSS 选择器定位。
// 多助手隔离：每个助手一个自己的 <webview>（按 agentId 注册），页面/导航/编号互不影响；
// 同一个助手内部的连续操作串行（否则它自己的 snapshot 编号会被自己打乱）。
import { normalizeUrl } from './components/BrowserPanel';

export interface BrowserViewLike extends HTMLElement {
  loadURL(url: string): Promise<void>;
  getURL(): string;
  getTitle(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  stop(): void;
  executeJavaScript<T = unknown>(code: string): Promise<T>;
  capturePage(): Promise<{ toDataURL(): string }>;
}

/** 同时最多挂几页；界面按这个数淘汰最久没用的那个 */
export const MAX_BROWSER_PAGES = 3;
/** 没有身份的调用（老的 MCP 配置、兜底）落到这一页 */
export const FALLBACK_PAGE = '__default';
/** 老板自己开的那一页，不被助手挤掉 */
export const OWNER_PAGE = 'owner';

const views = new Map<string, BrowserViewLike>();
const lastUsed = new Map<string, number>();
const busy = new Map<string, number>();
const chains = new Map<string, Promise<unknown>>();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 界面挂上/卸下一页时登记（null = 卸下） */
export function registerBrowserView(agentId: string, v: BrowserViewLike | null): void {
  if (v) views.set(agentId, v);
  else views.delete(agentId);
}

export function getBrowserView(agentId: string): BrowserViewLike | undefined {
  return views.get(agentId);
}

export function browserAgentIds(): string[] {
  return [...views.keys()];
}

export function isBrowserBusy(agentId: string): boolean {
  return (busy.get(agentId) ?? 0) > 0;
}

export function browserLastUsed(agentId: string): number {
  return lastUsed.get(agentId) ?? 0;
}

/** 要从现有页里淘汰谁：最久没用、且此刻不在执行操作的那个；都不行就返回 null */
export function pickEvictable(tabs: string[], keep?: string): string | null {
  let best: string | null = null;
  let at = Number.POSITIVE_INFINITY;
  for (const id of tabs) {
    if (id === keep || id === FALLBACK_PAGE || id === OWNER_PAGE) continue;
    if (isBrowserBusy(id)) continue;
    const t = browserLastUsed(id);
    if (t < at) {
      at = t;
      best = id;
    }
  }
  return best;
}

/** 同一个助手的操作排队执行；不同助手互不影响 */
function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  chains.set(key, next.catch(() => undefined));
  return next;
}

/** 这个助手的页没挂就请界面开一页，然后等元素挂上 */
async function ensureView(agentId: string, timeoutMs = 8_000): Promise<BrowserViewLike> {
  const hit = views.get(agentId);
  if (hit) return hit;
  window.dispatchEvent(new CustomEvent('studio:open-browser', { detail: { agentId } }));
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await sleep(200);
    const w = views.get(agentId);
    if (w) {
      await sleep(700); // 给它一点时间初始化进程
      return w;
    }
  }
  throw new Error(`浏览器页面不够用：同时最多 ${MAX_BROWSER_PAGES} 个助手在用，且每个都在忙着；等别的助手用完再试`);
}

/** 把 "3" / "[3]" / "#3" 变成选择器；其他原样当 CSS 选择器 */
function refSelector(ref: string): string {
  const v = ref.trim();
  const m = v.match(/^\[?#?(\d+)\]?$/);
  return m ? `[data-bot="${m[1]}"]` : v;
}

const SNAPSHOT_JS = `(() => {
  const sel = 'a,button,input,textarea,select,[role=button],[role=link],[onclick]';
  const all = Array.from(document.querySelectorAll(sel));
  const visible = all.filter((e) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden';
  }).slice(0, 150);
  return visible.map((e, i) => {
    e.setAttribute('data-bot', String(i));
    const tag = e.tagName.toLowerCase();
    const raw = (e.innerText || e.value || e.getAttribute('aria-label') || e.getAttribute('placeholder') || e.getAttribute('href') || '').toString();
    const label = raw.replace(/\\s+/g, ' ').trim().slice(0, 90);
    return '[' + i + '] <' + tag + '> ' + label;
  }).join('\\n');
})()`;

const CLICK_JS = (sel: string) => `(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return 'NOT_FOUND';
  el.scrollIntoView({ block: 'center' });
  el.click();
  return 'OK';
})()`;

const TYPE_JS = (sel: string, text: string, submit: boolean) => `(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return 'NOT_FOUND';
  el.scrollIntoView({ block: 'center' });
  el.focus();
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, ${JSON.stringify(text)}); else el.value = ${JSON.stringify(text)};
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  ${submit ? `el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
  if (el.form) el.form.requestSubmit();` : ''}
  return 'OK';
})()`;

async function runOp(op: string, args: Record<string, unknown>, agentId: string): Promise<unknown> {
  const w = await ensureView(agentId);
  switch (op) {
    case 'open': {
      const url = normalizeUrl(String(args.url ?? ''));
      await w.loadURL(url);
      await sleep(600);
      return `已打开 ${w.getURL()}（${w.getTitle() || '无标题'}）`;
    }
    case 'read': {
      const info = await w.executeJavaScript<{ url: string; title: string; text: string }>(
        `(() => ({ url: location.href, title: document.title, text: (document.body ? document.body.innerText : '').slice(0, 20000) }))()`,
      );
      return `地址：${info.url}\n标题：${info.title}\n\n${info.text}`;
    }
    case 'snapshot': {
      const text = await w.executeJavaScript<string>(SNAPSHOT_JS);
      return text || '（页面上没找到可点的元素）';
    }
    case 'click': {
      const before = w.getURL();
      const r = await w.executeJavaScript<string>(CLICK_JS(refSelector(String(args.ref ?? ''))));
      if (r === 'NOT_FOUND') return `没找到元素：${String(args.ref)}（先 browser_snapshot 看编号）`;
      await sleep(1500);
      const after = w.getURL();
      return after !== before
        ? `已点击 ${String(args.ref)}，跳到 ${after}`
        : `已点击 ${String(args.ref)}（地址没变：可能这个元素不跳转，或目标页被拦）`;
    }
    case 'type': {
      const r = await w.executeJavaScript<string>(TYPE_JS(refSelector(String(args.ref ?? '')), String(args.text ?? ''), args.submit === true));
      if (r === 'NOT_FOUND') return `没找到输入框：${String(args.ref)}`;
      await sleep(args.submit === true ? 1200 : 300);
      return `已填写${args.submit === true ? '并提交' : ''}：${String(args.text).slice(0, 60)}`;
    }
    case 'scroll': {
      const amount = Number(args.amount) > 0 ? Number(args.amount) : 600;
      const dy = args.direction === 'up' ? -amount : amount;
      await w.executeJavaScript(`window.scrollBy(0, ${dy}); true`);
      await sleep(300);
      return `已${dy > 0 ? '向下' : '向上'}滚动 ${Math.abs(dy)}px`;
    }
    case 'back': {
      if (!w.canGoBack()) return '没有上一页';
      w.goBack();
      await sleep(900);
      return `已后退到 ${w.getURL()}`;
    }
    case 'forward': {
      if (!w.canGoForward()) return '没有下一页';
      w.goForward();
      await sleep(900);
      return `已前进到 ${w.getURL()}`;
    }
    case 'reload': {
      w.reload();
      await sleep(1200);
      return `已刷新 ${w.getURL()}`;
    }
    case 'wait_for': {
      const sel = args.ref ? refSelector(String(args.ref)) : '';
      const text = args.text ? String(args.text) : '';
      const timeout = Math.min(20_000, Math.max(1_000, Number(args.timeoutMs) || 10_000));
      const started = Date.now();
      while (Date.now() - started < timeout) {
        const ok = await w.executeJavaScript<boolean>(`(() => {
          ${sel ? `if (document.querySelector(${JSON.stringify(sel)})) return true;` : ''}
          ${text ? `if ((document.body ? document.body.innerText : '').includes(${JSON.stringify(text)})) return true;` : ''}
          return false;
        })()`);
        if (ok) return '出现了';
        await sleep(400);
      }
      return `等了 ${Math.round(timeout / 1000)} 秒还没出现`;
    }
    case 'screenshot': {
      const img = await w.capturePage();
      const url = img.toDataURL();
      window.dispatchEvent(new CustomEvent('studio:browser-shot', { detail: { agentId, url } }));
      return '已截图，老板能在浏览器面板看到。';
    }
    case 'eval': {
      const code = String(args.code ?? '');
      const out = await w.executeJavaScript<unknown>(`(() => { ${code} })()`);
      const text = typeof out === 'string' ? out : JSON.stringify(out, null, 1);
      return `执行结果：${(text ?? 'undefined').slice(0, 8000)}`;
    }
    default:
      throw new Error(`不认识的浏览器操作：${op}`);
  }
}

export function execBrowserOp(op: string, args: Record<string, unknown>, agentId?: string): Promise<unknown> {
  const who = agentId || FALLBACK_PAGE;
  return serialized(who, async () => {
    busy.set(who, (busy.get(who) ?? 0) + 1);
    lastUsed.set(who, Date.now());
    try {
      return await runOp(op, args, who);
    } finally {
      busy.set(who, Math.max(0, (busy.get(who) ?? 1) - 1));
      lastUsed.set(who, Date.now());
    }
  });
}

/** 在 App 里装一次；返回取消函数 */
export function installBrowserAgent(): () => void {
  const api = window.studio;
  if (!api) return () => {};
  const off = api.onBrowserCommand((cmd) => {
    void execBrowserOp(cmd.op, cmd.args ?? {}, cmd.agentId)
      .then((data) => api.browserResult({ id: cmd.id, ok: true, data }))
      .catch((e: Error) => api.browserResult({ id: cmd.id, ok: false, error: e.message }));
  });
  return off;
}
