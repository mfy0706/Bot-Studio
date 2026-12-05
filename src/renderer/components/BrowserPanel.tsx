// 内置浏览器：右栏一个小窗，也能放大成整页。
// 多助手隔离：每个助手一页（标签切换），各用各的 <webview>，导航/编号互不影响；登录态仍然共享。
import { useEffect, useRef, useState } from 'react';
import { ArrowLeftOutlined, ArrowRightOutlined, CameraOutlined, CloseOutlined, ExpandOutlined, ReloadOutlined, StopOutlined } from '@ant-design/icons';
import { FALLBACK_PAGE, MAX_BROWSER_PAGES, OWNER_PAGE, getBrowserView, registerBrowserView, type BrowserViewLike } from '../browserAgent';
import { useT } from '../i18n';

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

interface PageState {
  url: string;
  loading: boolean;
  err: string | null;
  shot: string | null;
}

const EMPTY: PageState = { url: '', loading: false, err: null, shot: null };

interface Props {
  /** 已打开的页（助手 id，或 OWNER_PAGE） */
  tabs: string[];
  active: string | null;
  agents: Array<{ id: string; name: string }>;
  expanded?: boolean;
  onActive: (id: string) => void;
  onClose: (id: string) => void;
  onOpenMine: () => void;
}

export function BrowserPanel({ tabs, active, agents, expanded, onActive, onClose, onOpenMine }: Props) {
  const t = useT();
  const [states, setStates] = useState<Record<string, PageState>>({});
  const [input, setInput] = useState(HOME);

  const activeId = active && tabs.includes(active) ? active : (tabs[0] ?? null);
  const st = activeId ? (states[activeId] ?? EMPTY) : EMPTY;

  const patch = (id: string, p: Partial<PageState>) => setStates((prev) => ({ ...prev, [id]: { ...(prev[id] ?? EMPTY), ...p } }));

  // 切页时地址栏跟着换；用户正在输入时不动它（url 没变，不会触发）
  useEffect(() => {
    const s = activeId ? states[activeId] : undefined;
    setInput(s?.url || HOME);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, activeId ? states[activeId]?.url : '']);

  // 助手截图时直接显示在它自己那一页上
  useEffect(() => {
    const onShot = (e: Event) => {
      const d = (e as CustomEvent).detail as { agentId?: string; url?: string } | string;
      if (typeof d === 'string') {
        if (activeId) patch(activeId, { shot: d });
        return;
      }
      if (d?.agentId && d.url) patch(d.agentId, { shot: d.url });
    };
    window.addEventListener('studio:browser-shot', onShot as EventListener);
    return () => window.removeEventListener('studio:browser-shot', onShot as EventListener);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  const nameOf = (id: string) => (id === OWNER_PAGE ? t('browser.mine') : id === FALLBACK_PAGE ? t('browser.mine') : (agents.find((a) => a.id === id)?.name ?? id));

  const view = activeId ? getBrowserView(activeId) : undefined;

  const go = () => {
    if (!view) return;
    const url = normalizeUrl(input);
    patch(activeId!, { err: null });
    void view.loadURL(url).catch((e: Error) => patch(activeId!, { err: e.message }));
  };

  const shotNow = async () => {
    if (!view || !activeId) return;
    try {
      const img = await view.capturePage();
      patch(activeId, { shot: img.toDataURL() });
    } catch (e) {
      patch(activeId, { err: (e as Error).message });
    }
  };

  return (
    <div className={`browser ${expanded ? 'expanded' : ''}`}>
      <div className="browser-tabs">
        {tabs.map((id) => (
          <div key={id} className={`browser-tab ${id === activeId ? 'active' : ''}`} onClick={() => onActive(id)} title={nameOf(id)}>
            <span className="browser-tab-name">{nameOf(id)}</span>
            <button
              className="browser-tab-x"
              title={t('browser.closeTab')}
              onClick={(e) => { e.stopPropagation(); onClose(id); }}
            >
              <CloseOutlined />
            </button>
          </div>
        ))}
        <span className="browser-count">{t('browser.pageCount', { n: MAX_BROWSER_PAGES })}</span>
      </div>

      {tabs.length === 0 ? (
        <div className="browser-empty">
          <div className="browser-empty-title">{t('browser.emptyTabs')}</div>
          <div className="browser-empty-hint">{t('browser.emptyTabsHint')}</div>
          <button className="browser-open-mine" onClick={onOpenMine}>{t('browser.openMine')}</button>
        </div>
      ) : (
        <>
          <div className="browser-bar">
            <button className="browser-btn" title={t('browser.back')} onClick={() => view?.canGoBack() && view.goBack()}><ArrowLeftOutlined /></button>
            <button className="browser-btn" title={t('browser.forward')} onClick={() => view?.canGoForward() && view.goForward()}><ArrowRightOutlined /></button>
            <button className="browser-btn" title={st.loading ? t('browser.stop') : t('browser.reload')} onClick={() => (st.loading ? view?.stop() : view?.reload())}>
              {st.loading ? <StopOutlined /> : <ReloadOutlined />}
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
            {!expanded && <span className="browser-btn browser-btn-static"><ExpandOutlined /></span>}
          </div>
          {st.err && <div className="browser-err">{st.err}</div>}
          <div className="browser-pages">
            {tabs.map((id) => (
              <BrowserPane key={id} agentId={id} visible={id === activeId} onState={patch} />
            ))}
          </div>
          <div className="browser-status">{st.url}</div>
          {st.shot && (
            <div className="browser-shot" onClick={() => activeId && patch(activeId, { shot: null })}>
              <img src={st.shot} alt="screenshot" />
              <span className="browser-shot-hint">{t('browser.shotHint')}</span>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** 一页 = 一个助手的 <webview>；只有当前页可见，其余留在后台继续跑 */
function BrowserPane({ agentId, visible, onState }: { agentId: string; visible: boolean; onState: (id: string, p: Partial<PageState>) => void }) {
  const ref = useRef<BrowserViewLike | null>(null);

  useEffect(() => {
    const w = ref.current;
    if (!w) return;
    registerBrowserView(agentId, w);
    const onNav = (e: Event) => {
      const url = (e as unknown as { url?: string }).url ?? w.getURL();
      onState(agentId, { url });
    };
    const onStart = () => onState(agentId, { loading: true, err: null });
    const onStop = () => onState(agentId, { loading: false });
    const onFail = (e: Event) => {
      const d = e as unknown as { errorCode?: number; errorDescription?: string };
      // -3 是用户主动取消，不当错误
      if (d.errorCode !== -3) onState(agentId, { err: `${d.errorDescription ?? '打不开'} (${d.errorCode ?? '?'})`, loading: false });
      else onState(agentId, { loading: false });
    };
    w.addEventListener('did-navigate', onNav);
    w.addEventListener('did-navigate-in-page', onNav);
    w.addEventListener('did-start-loading', onStart);
    w.addEventListener('did-stop-loading', onStop);
    w.addEventListener('did-fail-load', onFail);
    return () => {
      w.removeEventListener('did-navigate', onNav);
      w.removeEventListener('did-navigate-in-page', onNav);
      w.removeEventListener('did-start-loading', onStart);
      w.removeEventListener('did-stop-loading', onStop);
      w.removeEventListener('did-fail-load', onFail);
      registerBrowserView(agentId, null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId]);

  return (
    <div className={`browser-pane ${visible ? 'on' : 'off'}`} aria-hidden={!visible}>
      <webview ref={ref as never} src={HOME} style={{ width: '100%', height: '100%' }} />
    </div>
  );
}
