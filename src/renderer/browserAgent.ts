// 浏览器执行器（渲染进程）：把助手的浏览器工具落成对 <webview> 的真实操作。
// 约定：快照给元素打 data-bot="N"，模型用 N 或 CSS 选择器定位。
import { normalizeUrl } from './components/BrowserPanel';

interface WebviewLike extends HTMLElement {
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

const view = (): WebviewLike | undefined => (window as unknown as { __browserView?: WebviewLike }).__browserView;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 浏览器面板没开就请界面打开它，然后等元素挂上 */
async function ensureView(timeoutMs = 6_000): Promise<WebviewLike> {
  let w = view();
  if (w) return w;
  window.dispatchEvent(new CustomEvent('studio:open-browser'));
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await sleep(200);
    w = view();
    if (w) {
      await sleep(700); // 给它一点时间初始化进程
      return w;
    }
  }
  throw new Error('浏览器没打开（界面里没有 webview）');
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

export async function execBrowserOp(op: string, args: Record<string, unknown>): Promise<unknown> {
  const w = await ensureView();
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
      window.dispatchEvent(new CustomEvent('studio:browser-shot', { detail: url }));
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

/** 在 App 里装一次；返回取消函数 */
export function installBrowserAgent(): () => void {
  const api = window.studio;
  if (!api) return () => {};
  const off = api.onBrowserCommand((cmd) => {
    void execBrowserOp(cmd.op, cmd.args ?? {})
      .then((data) => api.browserResult({ id: cmd.id, ok: true, data }))
      .catch((e: Error) => api.browserResult({ id: cmd.id, ok: false, error: e.message }));
  });
  return off;
}