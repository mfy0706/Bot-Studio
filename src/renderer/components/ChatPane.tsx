import { useEffect, useState } from 'react';
import { Button, Empty, Input, Space, Tag, Tooltip } from 'antd';
import { SendOutlined, PauseCircleOutlined } from '@ant-design/icons';
import type { AgentView, ChatItem, PendingItem } from '@shared/types';
import { useT } from '../i18n';
import { PendingCard } from './PendingCard';

interface Props {
  agent: AgentView | null;
  items: ChatItem[];
  pending: PendingItem[];
  onSend: (text: string) => void;
  onRespond: (requestId: string, resp: Record<string, unknown>) => void;
  onInterrupt: () => void;
}

export function ChatPane({ agent, items, pending, onSend, onRespond, onInterrupt }: Props) {
  const t = useT();
  const [text, setText] = useState('');
  const [stick, setStick] = useState(true);

  useEffect(() => {
    const el = document.querySelector('.chat-scroll');
    if (el && stick) el.scrollTop = el.scrollHeight;
  }, [items, pending, stick]);

  if (!agent) return <Empty description={t('app.select')} className="center-empty" />;

  const submit = () => {
    const v = text.trim();
    if (!v) return;
    onSend(v);
    setText('');
  };
  const authorLabel = (a?: string) => ({ user: t('chat.you'), agent: t('chat.agent'), system: t('chat.system'), automation: t('chat.script') } as Record<string, string>)[a ?? 'system'] ?? a;

  return (
    <div className="chat">
      <div
        className="chat-scroll"
        onScroll={(e) => {
          const el = e.currentTarget;
          setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 60);
        }}
      >
        {items.length === 0 && <Empty description={t('chat.empty', { name: agent.name })} className="center-empty" />}
        {items.map((it) => {
          if (it.kind === 'tool') {
            return (
              <div key={it.id} className={`tool-row ${it.toolOk === false ? 'fail' : ''}`}>
                <Tag color={it.toolOk === false ? 'error' : 'default'} className="tool-tag">{it.toolName || 'tool'}</Tag>
                <span className="tool-summary">{it.toolSummary}</span>
              </div>
            );
          }
          if (it.kind === 'error') return <div key={it.id} className="sys-row error">{it.text}</div>;
          if (it.kind === 'approval' || it.kind === 'prompt') {
            return <div key={it.id} className="sys-row"><pre className="sys-pre">{it.text}</pre></div>;
          }
          const mine = it.author === 'user' || it.author === 'automation';
          const streaming = it.author === 'agent' && agent.status === 'working' && items[items.length - 1]?.id === it.id;
          return (
            <div key={it.id} className={`msg ${mine ? 'mine' : it.author === 'system' ? 'sys' : 'theirs'}`}>
              <div className="msg-head">
                <span className="msg-author">{it.senderAgentId ? `${it.senderAgentId.slice(0, 8)}… ` : ''}{authorLabel(it.author)}</span>
                <span className="msg-time">{new Date(it.at).toLocaleTimeString()}</span>
              </div>
              <div className={`bubble ${streaming ? 'streaming' : ''}`}><pre>{it.text}</pre></div>
            </div>
          );
        })}
        {pending.map((p) => <PendingCard key={p.requestId} item={p} onRespond={onRespond} />)}
      </div>
      <div className="composer">
        <Input.TextArea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t('chat.placeholder', { name: agent.name })}
          autoSize={{ minRows: 2, maxRows: 8 }}
          onPressEnter={(e) => {
            if (!e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <Space>
          <Tooltip title={agent.status === 'working' ? t('chat.interruptTip') : t('chat.noTurn')}>
            <Button icon={<PauseCircleOutlined />} disabled={agent.status !== 'working'} onClick={onInterrupt} />
          </Tooltip>
          <Button type="primary" icon={<SendOutlined />} onClick={submit} disabled={!text.trim()}>{t('chat.send')}</Button>
        </Space>
      </div>
    </div>
  );
}
