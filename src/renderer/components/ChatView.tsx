import { useEffect, useMemo, useRef, useState } from 'react';
import { App as AntApp, Dropdown, Empty, Image, Input, Tooltip } from 'antd';
import {
  SendOutlined, StopOutlined, PlusOutlined, ColumnWidthOutlined, FileTextOutlined, RightOutlined, DownOutlined,
  LoadingOutlined, PictureOutlined, CloseOutlined, ThunderboltOutlined, SafetyOutlined, CheckOutlined, AppstoreAddOutlined, CopyOutlined, CheckCircleFilled,
} from '@ant-design/icons';
import type { AccessLevel, AgentView, ChatItem, PendingItem } from '@shared/types';
import { accessLabel, providerLabel, useT } from '../i18n';
import { api, errorText } from '../api';
import { PendingCard } from './PendingCard';
import { AgentPluginsModal } from './AgentPluginsModal';
import { Markdown } from './Markdown';
import { Avatar } from './ConversationList';

interface Props {
  agent: AgentView | null;
  items: ChatItem[];
  pending: PendingItem[];
  panelOpen: boolean;
  onTogglePanel: () => void;
  onComposerPlus: () => void;
  onNewThread: () => void;
  onSend: (text: string, attachments?: string[], front?: boolean) => void;
  onRespond: (requestId: string, resp: Record<string, unknown>) => void;
  onInterrupt: () => void;
  onAccess: (access: AccessLevel) => void;
  /** 草稿存在 App 里（按 agent+thread 分开），切页面/视图不丢 */
  draft: string;
  onDraft: (text: string) => void;
}

type Draft = { path: string; name: string; dataUrl?: string };

const IMAGE_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;
const baseName = (p: string) => p.split(/[\\/]/).pop() || p;

/** 粘贴板里的文件读成 base64（截图没有路径，只能走这条路存成临时文件） */
const fileToBase64 = (f: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? '').split(',')[1] ?? '');
    r.onerror = () => reject(r.error ?? new Error('读不出来'));
    r.readAsDataURL(f);
  });

/** 回合耗时格式化（Trae 风格：13m 1s） */
const formatDuration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}m ${s % 60}s`;
};

/** 取回答第一条非空行，抹掉行首的 markdown 记号，当回合摘要标题用 */
const firstLine = (text: string) =>
  (text.split('\n').find((l) => l.trim()) ?? '').replace(/^[#>*\-\s`]+/, '').trim();

/** 聊天区按回合组织：一轮 = 思考/工具时间线 + 最终回答。
 *  orphan = 没挂到回合的散件（理论上极少），就地渲染成时间线。 */
type Block =
  | { kind: 'item'; it: ChatItem }
  | { kind: 'orphan'; rows: ChatItem[] }
  | { kind: 'turn'; turnId: string; rows: ChatItem[]; final?: ChatItem };

export function ChatView({ agent, items, pending, panelOpen, onTogglePanel, onComposerPlus, onNewThread, onSend, onRespond, onInterrupt, onAccess, draft, onDraft }: Props) {
  const t = useT();
  const [stick, setStick] = useState(true);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [dragging, setDragging] = useState(false);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  /** 输入框附件的图片预览（点缩略图放大） */
  const [preview, setPreview] = useState<string | null>(null);
  const { message: toast } = AntApp.useApp();
  /** 输入框里当前选中的附件（复制/剪切/删除都作用在它身上） */
  const [selPath, setSelPath] = useState<string | null>(null);
  /** 输入框内部的"附件剪贴板"：复制/剪切后粘回来用（系统剪贴板存不住文件路径） */
  const clipRef = useRef<Draft[]>([]);
  const scroll = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = scroll.current;
    if (el && stick) el.scrollTop = el.scrollHeight;
  }, [items, pending, stick]);

  const blocks = useMemo<Block[]>(() => {
    const out: Block[] = [];
    const turns = new Map<string, { block: Extract<Block, { kind: 'turn' }>; emitted: boolean }>();
    const ensure = (tid: string) => {
      const g = turns.get(tid) ?? { block: { kind: 'turn' as const, turnId: tid, rows: [] }, emitted: false };
      turns.set(tid, g);
      return g;
    };
    for (const it of items) {
      if (it.kind === 'tool' || it.kind === 'thinking') {
        if (!it.turnId) { out.push({ kind: 'orphan', rows: [it] }); continue; }
        const g = ensure(it.turnId);
        g.block.rows.push(it);
        if (!g.emitted) { g.emitted = true; out.push(g.block); }
        continue;
      }
      if (it.kind === 'message' && it.author === 'agent') {
        if (!it.text?.trim()) continue; // 空的流式占位
        if (it.turnId) {
          const g = ensure(it.turnId);
          g.block.final = it;
          if (!g.emitted) { g.emitted = true; out.push(g.block); }
          continue;
        }
        out.push({ kind: 'item', it });
        continue;
      }
      out.push({ kind: 'item', it });
    }
    return out;
  }, [items]);

  const working = agent?.status === 'working';
  const busy = agent?.status !== 'idle';
  const canSend = Boolean(draft.trim()) || drafts.length > 0;

  /** 选中附件后：Ctrl+C 复制、Ctrl+X 剪切、Delete/Backspace 移除（正在打字时不抢键） */
  useEffect(() => {
    if (!selPath) return;
    const onKey = (e: KeyboardEvent) => {
      const sel = drafts.find((d) => d.path === selPath);
      if (!sel) return;
      if ((e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'x')) {
        if (hasTextSelection()) return;
        e.preventDefault();
        void copyDraft(sel, e.key === 'x');
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        const el = document.activeElement;
        const typing = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;
        if (typing && el.value) return;
        if (hasTextSelection()) return;
        e.preventDefault();
        removeDraft(sel.path);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selPath, drafts]);

  if (!agent) return <div className="main"><div className="chat-head" /><div className="chat-scroll"><Empty className="center-empty" description={t('app.select')} /></div><div className="composer" /></div>;

  const addFiles = async (paths: string[]) => {
    if (!paths.length) return;
    const next: Draft[] = [];
    for (const p of paths) {
      const d: Draft = { path: p, name: baseName(p) };
      if (IMAGE_RE.test(p)) {
        try {
          const r = await api.readFileData(p);
          if (r?.dataUrl) d.dataUrl = r.dataUrl;
        } catch { /* 预览失败不影响发送 */ }
      }
      next.push(d);
    }
    setDrafts((cur) => [...cur, ...next.filter((n) => !cur.some((c) => c.path === n.path))]);
  };

  const pick = async () => {
    try {
      await addFiles(await api.pickFiles());
    } catch (e) {
      console.error(errorText(e));
    }
  };

  const removeDraft = (p: string) => {
    setDrafts((cur) => cur.filter((x) => x.path !== p));
    setSelPath((cur) => (cur === p ? null : cur));
  };

  /** 粘贴进来的文件：有真实路径直接用；截图这类没路径的先落到临时目录 */
  const pasteFiles = async (files: File[]) => {
    const paths: string[] = [];
    for (const f of files) {
      const p = api.filePath(f);
      if (p) {
        paths.push(p);
        continue;
      }
      try {
        const b64 = await fileToBase64(f);
        if (!b64) throw new Error('读不出内容');
        paths.push(await api.savePaste(f.name || 'clipboard.png', b64));
      } catch (e) {
        toast.error(t('chat.pasteFail', { err: errorText(e) }));
      }
    }
    await addFiles(paths);
  };

  /** 复制（或剪切）一个附件：图片写进系统剪贴板，其他文件复制路径 */
  const copyDraft = async (d: Draft, cut = false) => {
    clipRef.current = [d];
    try {
      if (IMAGE_RE.test(d.path)) await api.copyImage(d.path);
      else await navigator.clipboard.writeText(d.path);
      toast.success(t(cut ? 'chat.attachCut' : 'chat.attachCopied', { name: d.name }));
    } catch (e) {
      toast.warning(t('chat.copyFail', { err: errorText(e) }));
    }
    if (cut) removeDraft(d.path);
  };

  /** 输入框里有没有选中文字：有的话 Ctrl+C/X 是给文字的，别抢 */
  const hasTextSelection = () => {
    const el = document.activeElement;
    if (el instanceof HTMLTextAreaElement && el.selectionStart !== el.selectionEnd) return true;
    return Boolean(window.getSelection()?.toString());
  };

  const onPaste = (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length) {
      e.preventDefault();
      void pasteFiles(files);
      return;
    }
    // 复制的是文件路径（非图片附件）：粘回来时按路径还原成附件
    const lines = (e.clipboardData?.getData('text/plain') ?? '').split(/\r?\n/).map((s) => s.trim());
    const back = clipRef.current.filter((d) => lines.includes(d.path)).map((d) => d.path);
    if (back.length) {
      e.preventDefault();
      void addFiles(back);
    }
  };

  const submit = (front: boolean) => {
    if (!canSend) return;
    onSend(draft.trim(), drafts.map((d) => d.path), front);
    onDraft('');
    setDrafts([]);
    setSelPath(null);
  };

  const accessMenu = {
    items: (['ask', 'workspace', 'full'] as AccessLevel[]).map((k) => ({
      key: k,
      label: (
        <div className="access-item">
          <div className="access-t">{accessLabel(k)}{agent.access === k ? <CheckOutlined className="access-ok" /> : null}</div>
          <div className="access-d">{t(`access.${k}.help`)}</div>
        </div>
      ),
    })),
    onClick: ({ key }: { key: string }) => onAccess(key as AccessLevel),
  };

  return (
    <section className="main">
      <header className="chat-head">
        <Avatar agent={agent} size="lg" />
        <span className="name">{agent.name}</span>
        <span className="sub">· {agent.title || accessLabel(agent.access)}</span>
        <Tooltip title={t('app.newThread')}><button className="icon-btn" style={{ width: 26, height: 26 }} onClick={onNewThread}><PlusOutlined /></button></Tooltip>
        <div className="right">
          <Tooltip title={t('plugins.joinTitle')}>
            <button className="icon-btn" onClick={() => setPluginsOpen(true)}><AppstoreAddOutlined /></button>
          </Tooltip>
          <Dropdown menu={accessMenu} trigger={['click']} placement="bottomRight">
            <button className="access-btn" title={t('agent.access')}>
              <SafetyOutlined />{accessLabel(agent.access)}<DownOutlined style={{ fontSize: 10 }} />
            </button>
          </Dropdown>
          <span className="model-badge">{providerLabel(agent.provider)}{agent.model ? ` · ${agent.model}` : ''}</span>
          <Tooltip title={t('chat.split')}><button className={`icon-btn ${panelOpen ? 'active' : ''}`} onClick={onTogglePanel}><ColumnWidthOutlined /></button></Tooltip>
        </div>
      </header>
      <div
        className="chat-scroll"
        ref={scroll}
        onScroll={(e) => {
          const el = e.currentTarget;
          setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
        }}
      >
        {blocks.length === 0 && <Empty className="center-empty" description={t('chat.empty', { name: agent.name })} />}
        {blocks.map((b) => {
          if (b.kind === 'turn') {
            const live = Boolean(working) && (!b.final || items[items.length - 1]?.turnId === b.turnId);
            return <TurnBlock key={b.turnId} agent={agent} rows={b.rows} final={b.final} live={live} />;
          }
          if (b.kind === 'orphan') {
            return (
              <div key={`orph-${b.rows[0]?.id}`} className="msg theirs turn">
                <div className="turn-body standalone">{b.rows.map((r) => <TlRow key={r.id} item={r} live={false} />)}</div>
              </div>
            );
          }
          const it = b.it;
          if (it.kind === 'error') return <div key={it.id} className="sys-row error">{it.text}</div>;
          if (it.kind === 'system') return <div key={it.id} className="sys-row compact-note">{it.text}</div>;
          if (it.kind === 'approval' || it.kind === 'prompt') return <div key={it.id} className="sys-row"><pre>{it.text}</pre></div>;
          const mine = it.author === 'user' || it.author === 'automation';
          return (
            <div key={it.id} className={`msg ${mine ? 'mine' : it.author === 'system' ? 'sys' : 'theirs'}`}>
              <div className="msg-head">
                {!mine && it.author !== 'system' && <Avatar agent={agent} size="sm" />}
                <span>{mine ? t('chat.you') : it.author === 'system' ? t('chat.system') : agent.name}</span>
                {mine && <span>{new Date(it.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}
              </div>
              <div className="msg-body">
                {mine || it.author === 'system' ? <span className="plain">{it.text ?? ''}</span> : <Markdown text={it.text ?? ''} />}
              </div>
              {it.attachments && it.attachments.length > 0 && <AttachmentRow items={it.attachments.map((a) => ({ path: a.relativePath, name: a.name, size: a.size }))} />}
            </div>
          );
        })}
        {pending.map((p) => <PendingCard key={p.requestId} item={p} onRespond={onRespond} />)}
      </div>
      <div
        className={`composer ${dragging ? 'dragging' : ''}`}
        onDragOver={(e) => {
          if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={() => setDragging(false)}
        onPaste={onPaste}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const paths = Array.from(e.dataTransfer?.files ?? []).map((f) => api.filePath(f)).filter(Boolean);
          void addFiles(paths);
        }}
      >
        {drafts.length > 0 && (
          <div className="attach-row">
            {drafts.map((d) => (
              <div
                key={d.path}
                className={`attach-chip ${selPath === d.path ? 'sel' : ''}`}
                title={t('chat.attachTip', { name: d.name })}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setSelPath((cur) => (cur === d.path ? null : d.path))}
              >
                {d.dataUrl
                  ? <img src={d.dataUrl} alt={d.name} title={t('chat.preview')} onClick={(e) => { e.stopPropagation(); setPreview(d.dataUrl ?? null); }} />
                  : <FileTextOutlined />}
                <span className="attach-name">{d.name}</span>
                <button className="attach-x" onClick={() => removeDraft(d.path)}><CloseOutlined /></button>
              </div>
            ))}
          </div>
        )}
        <div className="composer-line">
          <Tooltip title={t('chat.addImage')}><button className="round-btn" onClick={() => void pick()}><PictureOutlined /></button></Tooltip>
          <Tooltip title={t('panel.agent')}><button className="round-btn" onClick={onComposerPlus}><PlusOutlined /></button></Tooltip>
          <Input.TextArea
            value={draft}
            onChange={(e) => onDraft(e.target.value)}
            placeholder={t('chat.sendTo', { name: agent.name })}
            autoSize={{ minRows: 1, maxRows: 10 }}
            onPressEnter={(e) => {
              if (!e.shiftKey) {
                e.preventDefault();
                submit(false);
              }
            }}
          />
          {busy ? (
            <>
              <Tooltip title={t('chat.interruptTip')}>
                <button className="stop-btn" onClick={onInterrupt}><StopOutlined /></button>
              </Tooltip>
              <Tooltip title={t('chat.queueTip')}>
                <button className="send-btn ghost" disabled={!canSend} onClick={() => submit(false)}><SendOutlined /></button>
              </Tooltip>
              <Tooltip title={t('chat.jumpTip')}>
                <button className="send-btn jump" disabled={!canSend} onClick={() => submit(true)}><ThunderboltOutlined /></button>
              </Tooltip>
            </>
          ) : (
            <button className="send-btn" disabled={!canSend} onClick={() => submit(false)}><SendOutlined /></button>
          )}
        </div>
        {dragging && <div className="drop-hint">{t('chat.dropHint')}</div>}
      </div>
      <AgentPluginsModal agentId={agent.id} agentName={agent.name} open={pluginsOpen} onClose={() => setPluginsOpen(false)} />
      {/* 隐藏的 Image 只当预览弹层用：点输入框附件缩略图时打开 */}
      <Image style={{ display: 'none' }} src={preview ?? undefined} preview={{ visible: preview !== null, onVisibleChange: (v) => { if (!v) setPreview(null); } }} />
    </section>
  );
}

/** 助手消息（Trae 式平铺）：头像 + 名字在头，正文平铺，复制按钮和时间在底部 */
function AgentMessage({ agent, it, streaming }: { agent: AgentView; it: ChatItem; streaming: boolean }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <>
      <div className="msg-head">
        <Avatar agent={agent} size="sm" />
        <span>{agent.name}</span>
      </div>
      <div className={`msg-body ${streaming ? 'streaming' : ''}`}>
        <Markdown text={it.text ?? ''} />
      </div>
      {!streaming && (
        <div className="msg-actions">
          <Tooltip title={t('chat.copy')}>
            <button
              className="act-btn"
              onClick={() => {
                void navigator.clipboard.writeText(it.text ?? '').then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }).catch(() => { /* 剪贴板不可用就算了 */ });
              }}
            >
              {copied ? <CheckOutlined /> : <CopyOutlined />}
            </button>
          </Tooltip>
          <span className="time">{new Date(it.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
        </div>
      )}
      {it.attachments && it.attachments.length > 0 && <AttachmentRow items={it.attachments.map((a) => ({ path: a.relativePath, name: a.name, size: a.size }))} />}
    </>
  );
}

/** 回合块：Trae 式「✓ 摘要 · 任务耗时 Xm Ys ›」折叠条 + 步骤时间线 + 最终回答。
 *  执行中自动展开（能看到"正在执行/正在思考"），跑完自动收起成一行摘要；点头部可手动开合。 */
function TurnBlock({ agent, rows, final, live }: { agent: AgentView; rows: ChatItem[]; final?: ChatItem; live: boolean }) {
  const t = useT();
  const [manual, setManual] = useState<boolean | null>(null);
  const open = manual ?? live;
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(id);
  }, [live]);
  const start = rows[0]?.at ?? final?.at;
  const dur = start
    ? formatDuration((final ? new Date(final.at).getTime() : Date.now()) - new Date(start).getTime())
    : '';
  const title = final ? firstLine(final.text ?? '').slice(0, 90) : '';
  const streaming = live && Boolean(final);
  return (
    <div className="msg theirs turn">
      <button className="turn-head" onClick={() => setManual(!open)}>
        {final
          ? <CheckCircleFilled className="turn-check" />
          : <LoadingOutlined className="turn-spin" />}
        {final
          ? <span className="turn-title">{title}</span>
          : <span className="turn-title">{t('chat.duration', { d: dur })}</span>}
        {final && <span className="turn-dur">{dur}</span>}
        {rows.length > 0 && (open ? <DownOutlined className="turn-chev" /> : <RightOutlined className="turn-chev" />)}
      </button>
      {open && rows.length > 0 && (
        <div className="turn-body">
          {rows.map((r) => <TlRow key={r.id} item={r} live={live} />)}
        </div>
      )}
      {final && <AgentMessage agent={agent} it={final} streaming={streaming} />}
    </div>
  );
}

/** 时间线里的一步（思考 / 工具调用）：摘要行 + › 箭头，点开看详细内容 */
function TlRow({ item, live }: { item: ChatItem; live: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const think = item.kind === 'thinking';
  const thinkLive = think && live && !item.thinkingDone;
  const running = !think && item.toolOk === undefined;
  const tail = thinkLive ? (item.text ?? '').slice(-80).replace(/\s+/g, ' ') : '';
  const sum = think
    ? (thinkLive ? tail : t('chat.thought'))
    : `${running ? `${t('chat.executing')} ` : ''}${item.toolName ?? ''} ${item.toolSummary ?? ''}`.trim();
  return (
    <div className={`tl-row ${running || thinkLive ? 'running' : ''}`}>
      <button className="tl-row-head" onClick={() => setOpen((o) => !o)}>
        {running || thinkLive
          ? <LoadingOutlined />
          : <span className={`tl-dot ${item.toolOk === false ? 'fail' : 'ok'}`}>{item.toolOk === false ? '✕' : '✓'}</span>}
        <span className="tl-sum">{sum}</span>
        {open ? <DownOutlined /> : <RightOutlined />}
      </button>
      {open && (
        <div className="tl-detail">
          {think
            ? item.text
            : `${item.toolName ?? 'tool'}${item.toolSummary ? `\n${item.toolSummary}` : ''}${item.toolOk === false ? '\n✕ 失败' : ''}`}
        </div>
      )}
    </div>
  );
}

/** 消息里的附件：图片直接显示缩略图，点击应用内预览（lightbox）；其他显示文件名 */
function AttachmentRow({ items }: { items: Array<{ path: string; name: string; size: number }> }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    (async () => {
      const out: Record<string, string> = {};
      for (const it of items) {
        if (!IMAGE_RE.test(it.name)) continue;
        try {
          const r = await api.readFileData(it.path);
          if (r?.dataUrl) out[it.path] = r.dataUrl;
        } catch { /* 忽略单张失败 */ }
      }
      if (alive) setUrls(out);
    })();
    return () => { alive = false; };
  }, [items]);
  return (
    <div className="att-row">
      {items.map((a) =>
        urls[a.path] ? (
          <Image key={a.path} className="att-img" src={urls[a.path]} alt={a.name} width={220} />
        ) : (
          <div key={a.path} className="att"><FileTextOutlined /><span>{a.name}</span><span className="size">{a.size > 1024 ? `${Math.round(a.size / 1024)} KB` : `${a.size} B`}</span></div>
        ),
      )}
    </div>
  );
}
