// 任务页：只读的沟通记录 + 任务设置。
// 老板在助手页里跟助手说话；任务页只展示这个任务自己的沟通记录，任务之间互不串台。
import { useMemo, useState } from 'react';
import { Avatar as AntAvatar, Button, Tag, Tooltip } from 'antd';
import { CrownOutlined, ReloadOutlined, SettingOutlined, TeamOutlined } from '@ant-design/icons';
import type { AgentView, Channel, ChannelMessage, Routine } from '@shared/types';
import { useT } from '../i18n';
import { avatarColor } from '../avatarColor';
import { ChannelSettings } from './ChannelSettings';

interface Props {
  channel: Channel;
  agents: AgentView[];
  routines: Routine[];
  messages: ChannelMessage[];
  onChanged: (c: Channel) => void;
  onMessagesReset: () => void;
  onReload: () => void;
}

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function ChannelView({ channel, agents, routines, messages, onChanged, onMessagesReset, onReload }: Props) {
  const t = useT();
  const [settingsOpen, setSettingsOpen] = useState(() => new URLSearchParams(location.hash.replace(/^#/, '')).get('settings') === '1');

  const members = useMemo(
    () => channel.members.map((id) => agents.find((a) => a.id === id)).filter(Boolean) as AgentView[],
    [channel.members, agents],
  );
  const lead = members.find((a) => a.id === channel.leadAgentId) ?? members[0];

  return (
    <section className="main channel-view">
      <div className="chat-head">
        <span className="channel-dot" style={{ background: '#8b6cf6' }} />
        <span className="name">{channel.name}</span>
        {channel.title && <span className="sub">{channel.title}</span>}
        <Tag className="state-tag">{t('channel.recordReadonly')}</Tag>
        <div className="right">
          <Tooltip title={members.map((m) => m.name).join('、')}>
            <span className="channel-members">
              {members.slice(0, 4).map((m) => (
                <AntAvatar key={m.id} size={22} style={{ background: avatarColor(m.id), fontSize: 11 }}>{m.name.slice(0, 1)}</AntAvatar>
              ))}
              {members.length > 4 && <span className="more">+{members.length - 4}</span>}
            </span>
          </Tooltip>
          <Tooltip title={t('channel.reload')}>
            <Button size="small" icon={<ReloadOutlined />} onClick={onReload} />
          </Tooltip>
          <Button size="small" icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)}>{t('channel.settings')}</Button>
        </div>
      </div>

      <div className="chat-scroll channel-scroll">
        {messages.length === 0 && (
          <div className="channel-empty">
            <TeamOutlined />
            <p>{t('channel.recordEmpty')}</p>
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
