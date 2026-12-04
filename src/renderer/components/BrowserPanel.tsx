// 内置浏览器：右栏一个小窗，也能放大成整页。
// 用 Electron 的 <webview>（独立进程、无 Node、无 preload），地址栏 + 前进后退 + 截图。
import { useEffect, useRef, useState } from 'react';
import { ArrowLeftOutlined, ArrowRightOutlined, CameraOutlined, ExpandOutlined, ReloadOutlined, StopOutlined } from '@ant-design/icons';
import { useT } from '../i18n';

type WebviewTag = HTMLElement & {
  loadURL(url: string): Promise<void>;
  getURL(): string;
  getTitle(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  stop(): void;
  capturePage(): Promise<{ toDataURL(): string }>;
};

const HOME = 'https://www.bing.com';

/** 输入框里的内容变成 URL：像域名就补 https，否则当搜索词 */
export function normalizeUrl(raw: string): string {
  const v = raw.trim();
  if (!v) return HOME;
  if (/^https?:\/\//i.test(v)) return v;
  if (/^[\w-]+(\.[\w-]+)+(\/.*)?$/.test(v)) return `https://${v}`;
  if (v.startsWith('localhost') || /^\d+\.\d+\.\d+\.\d+/.test(v)) return `http://${v}`;
  return `https://www.bing.com/search?q=${encodeURIComponent(v)}`;
}

export function BrowserPanel({ onExpand, expanded }: { onExpand?: () => void; expanded?: boolean }) {
  const t = useT();
  const ref = useRef<WebviewTag | null>(null);
  const [input, setInput] = useState(HOME);
  const [current, setCurrent] = useState(HOME);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [shot, setShot] = useState<string | null>(null);

  useEffect(() => {
    const w = ref.current;
    if (!w) return;
    (window as unknown as { __browserView?: unknown }).__browserView = w;
    return () => {
      if ((window as unknown as { __browserView?: unknown }).__browserView === w) {
        (window as unknown as { __browserView?: unknown }).__browserView = undefined;
      }
    };
  }, []);

  // 助手截图时直接显示出来
  useEffect(() => {
    const onShot = (e: Event) => setShot((e as CustomEvent).detail as string);
    window.addEventListener('studio:browser-shot', onShot as EventListener);
    return () => window.removeEventListener('studio:browser-shot', onShot as EventListener);
  }, []);

  useEffect(() => {
    const w = ref.current;
    if (!w) return;
    const onNav = (e: Event) => {
      const url = (e as unknown as { url?: string }).url ?? w.getURL();
      setCurrent(url);
      setInput(url);
    };
    const onStart = () => { setLoading(true); setErr(null); };
    const onStop = () => setLoading(false);
    const onFail = (e: Event) => {
      const d = e as unknown as { errorCode?: number; errorDescription?: string };
      // -3 是用户主动取消，不当错误
      if (d.errorCode !== -3) setErr(`${d.errorDescription ?? '打不开'} (${d.errorCode ?? '?'})`);
      setLoading(false);
    };
    w.addEventListener('did-navigate', onNav);
    w.addEventListener('did-navigate-in-page', onNav);
    w.addEventListener('did-start-loading', onStart);
    w.addEventListener('did-stop-loading', onStop);
    w.addEventListener('did-fail-load', onFail as EventListener);
    return () => {
      w.removeEventListener('did-navigate', onNav);
      w.removeEventListener('did-navigate-in-page', onNav);
      w.removeEventListener('did-start-loading', onStart);
      w.removeEventListener('did-stop-loading', onStop);
      w.removeEventListener('did-fail-load', onFail as EventListener);
    };
  }, []);

  const go = () => {
    const w = ref.current;
    if (!w) return;
    const url = normalizeUrl(input);
    setErr(null);
    void w.loadURL(url).catch((e: Error) => setErr(e.message));
  };

  const shotNow = async () => {
    const w = ref.current;
    if (!w) return;
    try {
      const img = await w.capturePage();
      setShot(img.toDataURL());
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className={`browser ${expanded ? 'expanded' : ''}`}>
      <div className="browser-bar">
        <button className="browser-btn" title={t('browser.back')} onClick={() => ref.current?.canGoBack() && ref.current.goBack()}><ArrowLeftOutlined /></button>
        <button className="browser-btn" title={t('browser.forward')} onClick={() => ref.current?.canGoForward() && ref.current.goForward()}><ArrowRightOutlined /></button>
        <button className="browser-btn" title={loading ? t('browser.stop') : t('browser.reload')} onClick={() => (loading ? ref.current?.stop() : ref.current?.reload())}>
          {loading ? <StopOutlined /> : <ReloadOutlined />}
        </button>
        <input
          className="browser-url"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') go(); }}
          placeholder={t('browser.placeholder')}
          spellCheck={false}
        />
        <button className="browser-btn" title={t('browser.screenshot')} onClick={() => void shotNow()}><CameraOutlined /></button>
        {onExpand && <button className="browser-btn" title={t('browser.expand')} onClick={onExpand}><ExpandOutlined /></button>}
      </div>
      {err && <div className="browser-err">{err}</div>}
      <div className="browser-page">
        <webview ref={ref as never} src={HOME}  style={{ width: '100%', height: '100%' }} />
      </div>
      {shot && (
        <div className="browser-shot" onClick={() => setShot(null)}>
          <img src={shot} alt="screenshot" />
          <span className="browser-shot-hint">{t('browser.shotHint')}</span>
        </div>
      )}
      <div className="browser-status">{current}</div>
    </div>
  );
}