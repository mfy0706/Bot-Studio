// 任务对话：左边消息流，右边抽屉式"任务设置"（对应 OpenBot 的频道页）。
import { useMemo, useState } from 'react';
import { Avatar as AntAvatar, Button, Input, Select, Tooltip } from 'antd';
import { CrownOutlined, SendOutlined, SettingOutlined, TeamOutlined } from '@ant-design/icons';
import type { AgentView, Channel, ChannelMessage, Routine } from '@shared/types';
import { useT } from '../i18n';
import { avatarColor } from '../avatarColor';
import { ChannelSettings } from './ChannelSettings';

interface Props {
  channel: Channel;
  agents: AgentView[];
  routines: Routine[];
  messages: ChannelMessage[];
  busy?: boolean;
  onSend: (text: string, mentionAgentId?: string) => void;
  onChanged: (c: Channel) => void;
  onMessagesReset: () => void;
}

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function ChannelView({ channel, agents, routines, messages, busy, onSend, onChanged, onMessagesReset }: Props) {
  const t = useT();
  const [text, setText] = useState('');
  const [mention, setMention] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(() => new URLSearchParams(location.hash.replace(/^#/, '')).get('settings') === '1');

  const members = useMemo(
    () => channel.members.map((id) => agents.find((a) => a.id === id)).filter(Boolean) as AgentView[],
    [channel.members, agents],
  );
  const lead = members.find((a) => a.id === channel.leadAgentId) ?? members[0];

  const send = () => {
    const v = text.trim();
    if (!v) return;
    onSend(v, mention ?? undefined);
    setText('');
  };

  return (
    <section className="main channel-view">
      <div className="chat-head">
        <span className="channel-dot" style={{ background: '#8b6cf6' }} />
        <span className="name">{channel.name}</span>
        {channel.title && <span className="sub">{channel.title}</span>}
        <div className="right">
          <Tooltip title={members.map((m) => m.name).join('、')}>
            <span className="channel-members">
              {members.slice(0, 4).map((m) => (
                <AntAvatar key={m.id} size={22} style={{ background: avatarColor(m.id), fontSize: 11 }}>{m.name.slice(0, 1)}</AntAvatar>
              ))}
              {members.length > 4 && <span className="more">+{members.length - 4}</span>}
            </span>
          </Tooltip>
          <Button size="small" icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)}>{t('channel.settings')}</Button>
        </div>
      </div>

      <div className="chat-scroll channel-scroll">
        {messages.length === 0 && (
          <div className="channel-empty">
            <TeamOutlined />
            <p>{t('channel.emptyHint', { name: channel.name })}</p>
            <p className="muted">{t('channel.leadIs', { name: lead?.name ?? '—' })}</p>
          </div>
        )}
        {messages.map((m) => {
          if (m.author.kind === 'system') {
            return <div key={m.id} className="channel-system">{m.text}</div>;
          }
          if (m.author.kind === 'owner') {
            return (
              <div key={m.id} className="channel-msg owner">
                <div className="bubble">{m.text}</div>
                <div className="meta">{timeOf(m.at)}</div>
              </div>
            );
          }
          const agent = agents.find((a) => a.id === m.author.id);
          return (
            <div key={m.id} className="channel-msg agent">
              <AntAvatar size={28} style={{ background: avatarColor(m.author.id), fontSize: 12 }}>{m.author.name.slice(0, 1)}</AntAvatar>
              <div className="body">
                <div className="who">
                  {m.author.name}
                  {channel.leadAgentId === m.author.id && <CrownOutlined className="crown" />}
                </div>
                <div className="text">{m.text}</div>
                <div className="meta">{timeOf(m.at)}{agent?.status === 'working' ? ` · ${t('channel.working')}` : ''}</div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="composer channel-composer">
        <div className="channel-composer-row">
          <Select
            size="small"
            value={mention ?? ''}
            onChange={(v) => setMention(v || null)}
            style={{ width: 170 }}
            options={[{ value: '', label: t('channel.toLead', { name: lead?.name ?? '—' }) }, ...members.map((m) => ({ value: m.id, label: `@${m.name}` }))]}
          />
          <Input.TextArea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('channel.inputPlaceholder', { name: channel.name })}
            autoSize={{ minRows: 1, maxRows: 5 }}
            onPressEnter={(e) => {
              if (!e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <Button type="primary" icon={<SendOutlined />} loading={busy} onClick={send} disabled={!text.trim()} />
        </div>
      </div>

      <ChannelSettings
        open={settingsOpen}
        channel={channel}
        agents={agents}
        routines={routines}
        onClose={() => setSettingsOpen(false)}
        onChanged={onChanged}
        onMessagesReset={onMessagesReset}
      />
    </section>
  );
}