// 任务页：只读的沟通记录（任务里的对话 + 任务成员之间互发的消息）+ 任务设置。
// 老板在助手页里跟助手说话；任务页只展示这个任务自己的沟通记录，任务之间互不串台。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Avatar as AntAvatar, Button, Segmented, Tag, Tooltip } from 'antd';
import { CrownOutlined, DiffOutlined, ReloadOutlined, SettingOutlined, TeamOutlined } from '@ant-design/icons';
import type { AgentView, Channel, ChannelMessage, Routine, TeamMessageView } from '@shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { avatarColor } from '../avatarColor';
import { ChannelSettings } from './ChannelSettings';
import { DiffPanel } from './DiffPanel';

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
/** 和「沟通记录」页一致的完整时间 */
const fmtAt = (iso: string) => new Date(iso).toLocaleString([], { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

type Row =
  | { key: string; at: string; kind: 'channel'; m: ChannelMessage }
  | { key: string; at: string; kind: 'team'; m: TeamMessageView };

export function ChannelView({ channel, agents, routines, messages, onChanged, onMessagesReset, onReload }: Props) {
  const t = useT();
  const [settingsOpen, setSettingsOpen] = useState(() => new URLSearchParams(location.hash.replace(/^#/, '')).get('settings') === '1');
  const [team, setTeam] = useState<TeamMessageView[]>([]);
  const [scope, setScope] = useState<'all' | 'team'>('all');
  const [diffOpen, setDiffOpen] = useState(false);

  const members = useMemo(
    () => channel.members.map((id) => agents.find((a) => a.id === id)).filter(Boolean) as AgentView[],
    [channel.members, agents],
  );
  const lead = members.find((a) => a.id === channel.leadAgentId) ?? members[0];
  const memberKey = channel.members.join(',');

  /** 只取这个任务成员之间的沟通（后端按 agent_id / sender_agent_id 过滤） */
  const loadTeam = useCallback(async () => {
    try {
      setTeam(await api.call<TeamMessageView[]>('team.messages', 300, channel.members));
    } catch {
      setTeam([]);
    }
  }, [channel.members]);

  useEffect(() => {
    setTeam([]);
    void loadTeam();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel.id, memberKey]);

  // 任务里来了新消息时顺手刷新（成员之间的沟通不一定会触发 channel-message）
  useEffect(() => {
    void loadTeam();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages.length]);

  const rows = useMemo<Row[]>(() => {
    const channelRows: Row[] = messages.map((m) => ({ key: m.id, at: m.at, kind: 'channel', m }));
    const teamRows: Row[] = team.map((m) => ({ key: m.id, at: m.at, kind: 'team', m }));
    const all = scope === 'team' ? teamRows : [...channelRows, ...teamRows];
    return all.sort((a, b) => a.at.localeCompare(b.at));
  }, [messages, team, scope]);

  return (
    <section className="main channel-view">
      <div className="chat-head">
        <span className="channel-dot" style={{ background: '#8b6cf6' }} />
        <span className="name">{channel.name}</span>
        {channel.title && <span className="sub">{channel.title}</span>}
        <Tag className="state-tag">{t('channel.recordReadonly')}</Tag>
        <Segmented
          size="small"
          value={scope}
          onChange={(v) => setScope(v as 'all' | 'team')}
          options={[
            { value: 'all', label: t('channel.recordAll') },
            { value: 'team', label: t('channel.recordTeamOnly') },
          ]}
        />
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
            <Button size="small" icon={<ReloadOutlined />} onClick={() => { onReload(); void loadTeam(); }} />
          </Tooltip>
          <Button size="small" icon={<DiffOutlined />} onClick={() => setDiffOpen(true)}>{t('diff.button')}</Button>
          <Button size="small" icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)}>{t('channel.settings')}</Button>
        </div>
      </div>

      <div className="chat-scroll channel-scroll">
        {rows.length === 0 && (
          <div className="channel-empty">
            <TeamOutlined />
            <p>{t('channel.recordEmpty')}</p>
            <p className="muted">{t('channel.leadIs', { name: lead?.name ?? '—' })}</p>
          </div>
        )}
        {rows.map((row) => {
          if (row.kind === 'team') {
            const m = row.m;
            // 和「沟通记录」页一样的卡片：发 → 收 + 时间 + 原文
            return (
              <div key={row.key} className="team-row">
                <div className="team-row-head">
                  <Tag color="purple">{m.fromName}</Tag>
                  <span className="muted">→</span>
                  <Tag>{m.toName}</Tag>
                  <span className="team-row-at">{fmtAt(m.at)}</span>
                </div>
                <pre className="team-row-text">{m.text}</pre>
              </div>
            );
          }
          const m = row.m;
          if (m.author.kind === 'system') {
            return <div key={row.key} className="channel-system">{m.text}</div>;
          }
          if (m.author.kind === 'owner') {
            return (
              <div key={row.key} className="channel-msg owner">
                <div className="bubble">{m.text}</div>
                <div className="meta">{timeOf(m.at)}</div>
              </div>
            );
          }
          const agent = agents.find((a) => a.id === m.author.id);
          return (
            <div key={row.key} className="channel-msg agent">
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

      <DiffPanel open={diffOpen} channel={channel} onClose={() => setDiffOpen(false)} />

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
