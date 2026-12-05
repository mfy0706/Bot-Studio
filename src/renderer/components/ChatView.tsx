import { useEffect, useMemo, useRef, useState } from 'react';
import { Dropdown, Empty, Input, Tooltip } from 'antd';
import {
  SendOutlined, StopOutlined, PlusOutlined, ColumnWidthOutlined, FileTextOutlined, RightOutlined, DownOutlined,
  LoadingOutlined, PictureOutlined, CloseOutlined, ThunderboltOutlined, SafetyOutlined, CheckOutlined, AppstoreAddOutlined,
} from '@ant-design/icons';
import type { AccessLevel, AgentView, ChatItem, PendingItem } from '@shared/types';
import { accessLabel, providerLabel, useT } from '../i18n';
import { api, errorText } from '../api';
import { PendingCard } from './PendingCard';
import { AgentPluginsModal } from './AgentPluginsModal';
import { MermaidCard } from './MermaidCard';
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

type Block = { kind: 'text'; text: string } | { kind: 'code'; lang: string; text: string } | { kind: 'mermaid'; text: string };
type Draft = { path: string; name: string; dataUrl?: string };

/** 把正文按 ``` 围栏切块：mermaid 单独渲染成卡片，其余代码块灰底 */
function splitBlocks(src: string): Block[] {
  const out: Block[] = [];
  const re = /```(\w*)\r?\n([\s\S]*?)```/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (m.index > last) out.push({ kind: 'text', text: src.slice(last, m.index) });
    const lang = m[1].toLowerCase();
    out.push(lang === 'mermaid' ? { kind: 'mermaid', text: m[2] } : { kind: 'code', lang, text: m[2] });
    last = m.index + m[0].length;
  }
  if (last < src.length) out.push({ kind: 'text', text: src.slice(last) });
  return out;
}

const IMAGE_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;
const baseName = (p: string) => p.split(/[\\/]/).pop() || p;

export function ChatView({ agent, items, pending, panelOpen, onTogglePanel, onComposerPlus, onNewThread, onSend, onRespond, onInterrupt, onAccess, draft, onDraft }: Props) {
  const t = useT();
  const [stick, setStick] = useState(true);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [dragging, setDragging] = useState(false);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const scroll = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = scroll.current;
    if (el && stick) el.scrollTop = el.scrollHeight;
  }, [items, pending, stick]);

  /** 把连续的工具项折到所属回合的消息里（"N 个步骤"） */
  const { messages, stepsByTurn } = useMemo(() => {
    const steps: Record<string, ChatItem[]> = {};
    const msgs: ChatItem[] = [];
    for (const it of items) {
      if (it.kind === 'tool') {
        (steps[it.turnId ?? '_'] ??= []).push(it);
        continue;
      }
      if (it.kind === 'message' && it.author === 'agent' && !it.text?.trim()) continue; // 空的流式占位
      msgs.push(it);
    }
    return { messages: msgs, stepsByTurn: steps };
  }, [items]);

  const working = agent?.status === 'working';
  const busy = agent?.status !== 'idle';
  const canSend = Boolean(draft.trim()) || drafts.length > 0;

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

  const submit = (front: boolean) => {
    if (!canSend) return;
    onSend(draft.trim(), drafts.map((d) => d.path), front);
    onDraft('');
    setDrafts([]);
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
        {messages.length === 0 && <Empty className="center-empty" description={t('chat.empty', { name: agent.name })} />}
        {messages.map((it) => {
          if (it.kind === 'error') return <div key={it.id} className="sys-row error">{it.text}</div>;
          if (it.kind === 'system') return <div key={it.id} className="sys-row compact-note">{it.text}</div>;
          if (it.kind === 'approval' || it.kind === 'prompt') return <div key={it.id} className="sys-row"><pre>{it.text}</pre></div>;
          if (it.kind === 'thinking') return <ThinkingBlock key={it.id} item={it} live={working && !it.thinkingDone} />;
          const mine = it.author === 'user' || it.author === 'automation';
          const isLast = messages[messages.length - 1]?.id === it.id;
          const streaming = it.author === 'agent' && agent.status === 'working' && isLast;
          const steps = stepsByTurn[it.turnId ?? '_'] ?? [];
          const authorName = mine ? t('chat.you') : it.author === 'system' ? t('chat.system') : agent.name;
          return (
            <div key={it.id} className={`msg ${mine ? 'mine' : it.author === 'system' ? 'sys' : 'theirs'}`}>
              <div className="msg-head">
                {!mine && it.author !== 'system' && <Avatar agent={agent} size="sm" />}
                <span>{authorName}</span>
                <span>{new Date(it.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
              </div>
              <div className={`msg-body ${streaming ? 'streaming' : ''}`}>
                {splitBlocks(it.text ?? '').map((b, i) => b.kind === 'text' ? <span key={i}>{b.text}</span> : b.kind === 'code' ? <pre key={i} className="code">{b.text}</pre> : <MermaidCard key={i} code={b.text} />)}
              </div>
              {it.attachments && it.attachments.length > 0 && <AttachmentRow items={it.attachments.map((a) => ({ path: a.relativePath, name: a.name, size: a.size }))} />}
              {steps.length > 0 && <Steps steps={steps} live={streaming} />}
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
              <div key={d.path} className="attach-chip" title={d.name}>
                {d.dataUrl ? <img src={d.dataUrl} alt={d.name} /> : <FileTextOutlined />}
                <span className="attach-name">{d.name}</span>
                <button className="attach-x" onClick={() => setDrafts((cur) => cur.filter((x) => x.path !== d.path))}><CloseOutlined /></button>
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
    </section>
  );
}

/** 思考过程：流式时展开，结束后收起；点标题可手动开合 */
function ThinkingBlock({ item, live }: { item: ChatItem; live: boolean }) {
  const t = useT();
  const [manual, setManual] = useState<boolean | null>(null);
  const open = manual ?? live;
  return (
    <div className={`think ${live ? 'live' : ''}`}>
      <button className="think-head" onClick={() => setManual(!open)}>
        {live ? <LoadingOutlined /> : <span className="think-dot" />}
        <span>{live ? t('chat.thinking') : t('chat.thought')}</span>
        {open ? <DownOutlined /> : <RightOutlined />}
      </button>
      {open && <pre className="think-body">{item.text}</pre>}
    </div>
  );
}

/** 消息里的附件：图片直接显示缩略图，其他显示文件名 */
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
          <a key={a.path} className="att-img" href={urls[a.path]} target="_blank" rel="noreferrer" title={a.name}><img src={urls[a.path]} alt={a.name} /></a>
        ) : (
          <div key={a.path} className="att"><FileTextOutlined /><span>{a.name}</span><span className="size">{a.size > 1024 ? `${Math.round(a.size / 1024)} KB` : `${a.size} B`}</span></div>
        ),
      )}
    </div>
  );
}

function Steps({ steps, live }: { steps: ChatItem[]; live: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const done = steps.filter((s) => s.toolOk !== undefined).length;
  const failed = steps.filter((s) => s.toolOk === false).length;
  return (
    <>
      <div className="meta">
        <span className="steps" onClick={() => setOpen((o) => !o)}>{open ? <DownOutlined /> : <RightOutlined />}{t('chat.steps', { n: steps.length })}{failed ? <span style={{ color: 'var(--red)' }}>· {failed} 失败</span> : null}</span>
        <span>{live || done < steps.length ? t('chat.running') : ''}</span>
      </div>
      {open && (
        <div className="steps-list">
          {steps.map((s) => (
            <div key={s.id} className="step">
              <span className={s.toolOk === false ? 'fail' : s.toolOk ? 'ok' : ''}>{s.toolOk === false ? '✕' : s.toolOk ? '✓' : '•'}</span>
              <code>{s.toolName || 'tool'}</code>
              <span>{s.toolSummary}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
