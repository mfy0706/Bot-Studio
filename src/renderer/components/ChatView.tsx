import { useEffect, useMemo, useRef, useState } from 'react';
import { Empty, Input, Tooltip } from 'antd';
import { SendOutlined, PauseCircleOutlined, PlusOutlined, ColumnWidthOutlined, FileTextOutlined, RightOutlined, DownOutlined } from '@ant-design/icons';
import type { AgentView, ChatItem, PendingItem } from '@shared/types';
import { accessLabel, providerLabel, useT } from '../i18n';
import { PendingCard } from './PendingCard';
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
  onSend: (text: string) => void;
  onRespond: (requestId: string, resp: Record<string, unknown>) => void;
  onInterrupt: () => void;
}

type Block = { kind: 'text'; text: string } | { kind: 'code'; lang: string; text: string } | { kind: 'mermaid'; text: string };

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

export function ChatView({ agent, items, pending, panelOpen, onTogglePanel, onComposerPlus, onNewThread, onSend, onRespond, onInterrupt }: Props) {
  const t = useT();
  const [text, setText] = useState('');
  const [stick, setStick] = useState(true);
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

  if (!agent) return <div className="main"><div className="chat-head" /><div className="chat-scroll"><Empty className="center-empty" description={t('app.select')} /></div><div className="composer" /></div>;

  const submit = () => {
    const v = text.trim();
    if (!v) return;
    onSend(v);
    setText('');
  };

  return (
    <section className="main">
      <header className="chat-head">
        <Avatar agent={agent} size="lg" />
        <span className="name">{agent.name}</span>
        <span className="sub">· {agent.title || accessLabel(agent.access)}</span>
        <Tooltip title={t('app.newThread')}><button className="icon-btn" style={{ width: 26, height: 26 }} onClick={onNewThread}><PlusOutlined /></button></Tooltip>
        <div className="right">
          <span className="model-badge"><span className="lv">{accessLabel(agent.access)}</span>{providerLabel(agent.provider)}{agent.model ? ` · ${agent.model}` : ''}</span>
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
              {it.attachments && it.attachments.length > 0 && (
                <div className="att-row">
                  {it.attachments.map((a) => (
                    <div key={a.id} className="att"><FileTextOutlined /><span>{a.name}</span><span className="size">{a.size > 1024 ? `${Math.round(a.size / 1024)} KB` : `${a.size} B`}</span></div>
                  ))}
                </div>
              )}
              {steps.length > 0 && <Steps steps={steps} />}
            </div>
          );
        })}
        {pending.map((p) => <PendingCard key={p.requestId} item={p} onRespond={onRespond} />)}
      </div>
      <div className="composer">
        <Tooltip title={t('panel.agent')}><button className="round-btn" onClick={onComposerPlus}><PlusOutlined /></button></Tooltip>
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t('chat.sendTo', { name: agent.name })}
          onPressEnter={(e) => { if (!e.shiftKey) { e.preventDefault(); submit(); } }}
        />
        <Tooltip title={agent.status === 'working' ? t('chat.interrupt') : t('chat.noTurn')}>
          <button className="round-btn" disabled={agent.status !== 'working'} onClick={onInterrupt}><PauseCircleOutlined /></button>
        </Tooltip>
        <button className="send-btn" disabled={!text.trim()} onClick={submit}><SendOutlined /></button>
      </div>
    </section>
  );
}

function Steps({ steps }: { steps: ChatItem[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const done = steps.filter((s) => s.toolOk !== undefined).length;
  const failed = steps.filter((s) => s.toolOk === false).length;
  return (
    <>
      <div className="meta">
        <span className="steps" onClick={() => setOpen((o) => !o)}>{open ? <DownOutlined /> : <RightOutlined />}{t('chat.steps', { n: steps.length })}{failed ? <span style={{ color: 'var(--red)' }}>· {failed} 失败</span> : null}</span>
        <span>{done < steps.length ? '进行中…' : ''}</span>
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
