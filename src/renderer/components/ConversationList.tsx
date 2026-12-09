// 左区：最左竖排图标条（助手 / 资料库 / 任务 / 插件 / 流水线 / 定时 / 队列 / 终端 / 驱动）+ 列表列。
// 助手列表支持右键菜单（置顶/标未读/静音/新话题/新窗口/移动到分组/编辑/复制/隐藏/删除）。
import { useState } from 'react';
import { Dropdown, Input, Popconfirm, Tag, Tooltip } from 'antd';
import {
  PlusOutlined, SearchOutlined, FilterOutlined, DownOutlined, ToolOutlined, AppstoreOutlined,
  ClockCircleOutlined, UnorderedListOutlined, CodeOutlined, ApiOutlined, SettingOutlined,
  GlobalOutlined, QuestionCircleOutlined, FolderOutlined, FolderOpenOutlined, TeamOutlined, MoreOutlined, InboxOutlined,
  PushpinOutlined, MessageOutlined, BellOutlined, PlusCircleOutlined, ExportOutlined, SwapOutlined,
  EditOutlined, CopyOutlined, EyeInvisibleOutlined, DeleteOutlined, NodeIndexOutlined, CalendarOutlined,
  BarChartOutlined,
} from '@ant-design/icons';
import type { AgentView, Channel, PendingItem, Thread } from '@shared/types';
import { accessLabel, useT } from '../i18n';
import { avatarColor } from '../avatarColor';

export type IconKey = 'agents' | 'channels' | 'library' | 'workflow' | 'browser' | 'schedule' | 'plugins' | 'routines' | 'queue' | 'usage' | 'terminal' | 'drivers' | 'global';
export type SideSection = 'agents' | 'channels' | 'library';
export type LibraryScope = { kind: 'all' | 'recent' | 'unfiled'; agentId?: undefined } | { kind: 'agent'; agentId: string };

interface Props {
  section: SideSection;
  onSection: (s: SideSection) => void;
  agents: AgentView[];
  channels: Channel[];
  pending: PendingItem[];
  threadsByAgent: Record<string, Thread[]>;
  selectedAgentId: string | null;
  selectedThreadId: string | null;
  selectedChannelId: string | null;
  onSelect: (agentId: string, threadId: string) => void;
  onSelectChannel: (channelId: string) => void;
  onAddAgent: () => void;
  /** 新建 Bot：用 CLI 工具干活的那种 */
  onAddBot: () => void;
  onCreateChannel: () => void;
  libraryScope: LibraryScope;
  onLibraryScope: (s: LibraryScope) => void;
  libraryQuery: string;
  onLibraryQuery: (q: string) => void;
  onAgentAction: (key: string, agent: AgentView) => void;
  onDeleteThread: (agentId: string, threadId: string) => void;
  /** 工作流/插件这类整页视图：只留最左图标条，不显示任务/助手列表 */
  compact?: boolean;
  activeIcon: IconKey | null;
  onIcon: (k: IconKey | null) => void;
}

/** 头像：用 id 的哈希取色，几何图形区分 */
export function Avatar({ agent, size }: { agent: Pick<AgentView, 'id' | 'name' | 'status'>; size?: 'sm' | 'lg' }) {
  const c = avatarColor(agent.id);
  const shape = ['50%', '30% 70% 70% 30% / 30% 30% 70% 70%', '22%', '45% 55% 55% 45% / 55% 45% 55% 45%'][hash(agent.id) % 4];
  return (
    <div className={`avatar ${size ?? ''}`}>
      <div className="avatar-geo" style={{ background: c, borderRadius: shape }}>{agent.name.slice(0, 1).toUpperCase()}</div>
      <span className={`dot ${agent.status === 'working' ? 'working' : agent.status === 'waiting' ? 'waiting' : ''}`} />
    </div>
  );
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function ConversationList(props: Props) {
  const t = useT();
  const { section, onSection, agents, channels, pending, threadsByAgent, selectedAgentId, selectedThreadId, selectedChannelId,
    onSelect, onSelectChannel, onAddAgent, onAddBot, onCreateChannel, libraryScope, onLibraryScope, libraryQuery, onLibraryQuery, onAgentAction, onDeleteThread, activeIcon, onIcon } = props;
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    const e = new URLSearchParams(location.hash.replace(/^#/, '')).get('expand');
    return e ? { [e]: false } : {};
  });
  const [hiddenOpen, setHiddenOpen] = useState(false);
  /** 任务集合折叠状态（默认展开） */
  const [groupClosed, setGroupClosed] = useState<Record<string, boolean>>({});

  const needs = (a: AgentView) => (a.muted ? 0 : pending.filter((p) => p.agentId === a.id).length + (a.queueLength > 0 ? 1 : 0));
  const hits = (a: AgentView) => !q || a.name.toLowerCase().includes(q.toLowerCase()) || (a.title ?? '').toLowerCase().includes(q.toLowerCase());
  const visible = agents.filter((a) => !a.hidden && hits(a)).filter((a) => (tab === 'unread' ? needs(a) > 0 || a.unread : true));
  const pinnedFirst = (list: AgentView[]) => [...list.filter((a) => a.pinned), ...list.filter((a) => !a.pinned)];
  const rest = visible;
  const hidden = agents.filter((a) => a.hidden);
  const shownChannels = channels.filter((c) => !q || `${c.name} ${c.title}`.toLowerCase().includes(q.toLowerCase()));

  const unread = section === 'agents' ? agents.reduce((n, a) => n + (a.hidden || a.muted ? 0 : needs(a) + (a.unread ? 1 : 0)), 0) : 0;

  const agentMenu = (a: AgentView) => ({
    items: [
      { key: 'pin', icon: <PushpinOutlined />, label: a.pinned ? t('agent.menu.unpin') : t('agent.menu.pin') },
      { key: 'unread', icon: <MessageOutlined />, label: a.unread ? t('agent.menu.markRead') : t('agent.menu.markUnread') },
      { key: 'mute', icon: <BellOutlined />, label: a.muted ? t('agent.menu.unmute') : t('agent.menu.mute') },
      { type: 'divider' as const },
      { key: 'newThread', icon: <PlusCircleOutlined />, label: t('agent.menu.newThread') },
      { key: 'openWindow', icon: <ExportOutlined />, label: t('agent.menu.openWindow') },
      {
        key: 'moveTo',
        icon: <SwapOutlined />,
        label: t('agent.menu.moveTo'),
        children: [
          { key: 'move:', label: t('agent.menu.noTask') },
          ...channels.map((c) => ({ key: `move:${c.id}`, label: c.name })),
          { type: 'divider' as const },
          { key: 'move:new', label: t('agent.menu.newTask') },
        ],
      },
      { type: 'divider' as const },
      { key: 'edit', icon: <EditOutlined />, label: t('agent.menu.edit') },
      { key: 'duplicate', icon: <CopyOutlined />, label: t('agent.menu.duplicate') },
      { key: 'hide', icon: <EyeInvisibleOutlined />, label: a.hidden ? t('agent.menu.restore') : t('agent.menu.hide') },
      { type: 'divider' as const },
      { key: 'delete', icon: <DeleteOutlined />, label: t('agent.menu.delete'), danger: true },
    ],
    onClick: ({ key }: { key: string }) => onAgentAction(key, a),
  });

  const renderAgent = (a: AgentView) => {
    const threads = threadsByAgent[a.id] ?? [];
    const isCollapsed = collapsed[a.id] ?? true;
    const main = threads[0];
    const active = a.id === selectedAgentId && (selectedThreadId == null || selectedThreadId === main?.id);
    const n = pending.filter((p) => p.agentId === a.id).length;
    return (
      <div key={a.id}>
        <Dropdown menu={agentMenu(a)} trigger={['contextMenu']}>
          <div className={`conv-item ${active ? 'active' : ''} ${a.unread ? 'unread' : ''}`} onClick={() => onSelect(a.id, main?.id ?? '')}>
            <Avatar agent={a} />
            <div className="conv-title">
              {a.pinned && <PushpinOutlined className="pin-icon" />}
              {a.name}
              {a.kind === 'bot' && <Tag color="purple" className="qtag" style={{ marginLeft: 6 }}>BOT</Tag>}
              {n > 0 && !a.muted && <Tag color="warning" className="badge" style={{ marginLeft: 6 }}>{n}</Tag>}
              {a.unread && <span className="unread-dot" />}
              {a.muted && <BellOutlined className="mute-icon" />}
              {a.status === 'working' && <span className="muted" style={{ marginLeft: 6 }}>●</span>}
            </div>
            <div className="conv-time">
              {a.queueLength > 0 && !a.muted && <Tag className="qtag">{a.queueLength}</Tag>}
              {threads.length > 1 && <DownOutlined className={`chev ${isCollapsed ? 'collapsed' : ''}`} style={{ fontSize: 10, marginLeft: 6 }} onClick={(e) => { e.stopPropagation(); setCollapsed((c) => ({ ...c, [a.id]: !isCollapsed })); }} />}
            </div>
            <div className="conv-preview">{a.lastPreview || a.title || accessLabel(a.access)}</div>
          </div>
        </Dropdown>
        {!isCollapsed && threads.slice(1).map((th) => (
          <div key={th.id} className={`conv-item sub ${a.id === selectedAgentId && th.id === selectedThreadId ? 'active' : ''}`} onClick={() => onSelect(a.id, th.id)}>
            <div className="avatar" style={{ background: 'rgba(255,255,255,.06)', color: 'var(--muted)', fontSize: 12 }}>↳</div>
            <div className="conv-title">{th.title}</div>
            <div className="conv-time">
              <span className="sub-time">{fmtTime(th.createdAt)}</span>
              <Popconfirm
                title={t('thread.deleteConfirm')}
                okText={t('thread.delete')}
                cancelText={t('channel.cancel')}
                onConfirm={() => onDeleteThread(a.id, th.id)}
              >
                <button className="thread-del-btn" title={t('thread.delete')} onClick={(e) => e.stopPropagation()}><DeleteOutlined /></button>
              </Popconfirm>
            </div>
            <div className="conv-preview">{th.parentTurnId ? '子任务' : '对话'}</div>
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className={`shell-left ${props.compact ? 'compact' : ''}`}>
      <nav className="rail">
        <Tooltip title={t('nav.assistants')} placement="right">
          <button className={`rail-logo ${section === 'agents' && !activeIcon ? 'on' : ''}`} onClick={() => onSection('agents')}>B</button>
        </Tooltip>
        <Tooltip title={t('nav.library')} placement="right">
          <button className={`rail-btn ${section === 'library' && !activeIcon ? 'active' : ''}`} onClick={() => onSection('library')}><FolderOpenOutlined /></button>
        </Tooltip>
        <Tooltip title={t('nav.tasks')} placement="right">
          <button className={`rail-btn ${section === 'channels' && !activeIcon ? 'active' : ''}`} onClick={() => onSection('channels')}><TeamOutlined /></button>
        </Tooltip>
        <Icon k="plugins" active={activeIcon} onIcon={onIcon} title={t('nav.plugins')}><AppstoreOutlined /></Icon>
        <Icon k="workflow" active={activeIcon} onIcon={onIcon} title={t('nav.workflow')}><NodeIndexOutlined /></Icon>
        <Icon k="schedule" active={activeIcon} onIcon={onIcon} title={t('nav.schedule')}><CalendarOutlined /></Icon>
        <Icon k="queue" active={activeIcon} onIcon={onIcon} title={t('app.queue')}><UnorderedListOutlined /></Icon>
        <Icon k="usage" active={activeIcon} onIcon={onIcon} title={t('nav.usage')}><BarChartOutlined /></Icon>
        <Icon k="terminal" active={activeIcon} onIcon={onIcon} title={t('app.terminal')}><CodeOutlined /></Icon>
        <Icon k="browser" active={activeIcon} onIcon={onIcon} title={t('nav.browser')}><GlobalOutlined /></Icon>
        <Icon k="drivers" active={activeIcon} onIcon={onIcon} title={t('nav.drivers')}><ApiOutlined /></Icon>
        <span className="spacer" />
        <Tooltip title={t('nav.settings')} placement="right"><button className="rail-btn" onClick={() => onIcon('global')}><SettingOutlined /></button></Tooltip>
        <Tooltip title="README" placement="right"><button className="rail-btn"><QuestionCircleOutlined /></button></Tooltip>
      </nav>

      {!props.compact && (
      <aside className="sider">
        <div className="sider-search">
          <Input
            prefix={<SearchOutlined />}
            placeholder={section === 'library' ? t('library.search') : t('conv.search')}
            value={section === 'library' ? libraryQuery : q}
            onChange={(e) => (section === 'library' ? onLibraryQuery(e.target.value) : setQ(e.target.value))}
            allowClear
          />
          <Tooltip title={t('conv.search')}><button className="icon-btn"><FilterOutlined /></button></Tooltip>
          {section !== 'library' && (
            section === 'agents' ? (
              <Dropdown
                trigger={['click']}
                menu={{
                  items: [
                    { key: 'assistant', label: t('conv.new'), onClick: onAddAgent },
                    { key: 'bot', label: t('conv.newBot'), onClick: onAddBot },
                  ],
                }}
              >
                <Tooltip title={`${t('conv.new')} / ${t('conv.newBot')}`}>
                  <button className="icon-btn primary"><PlusOutlined /></button>
                </Tooltip>
              </Dropdown>
            ) : (
              <Tooltip title={t('channel.new')}>
                <button className="icon-btn primary" onClick={onCreateChannel}><PlusOutlined /></button>
              </Tooltip>
            )
          )}
        </div>
        {section !== 'library' && (
          <div className="sider-tabs">
            <button className={tab === 'all' ? 'active' : ''} onClick={() => setTab('all')}>{section === 'agents' ? t('conv.all') : t('channel.all')}</button>
            <button className={tab === 'unread' ? 'active' : ''} onClick={() => setTab('unread')}>{t('conv.unread')}<span className="count">{unread}</span></button>
            <span className="spacer" />
            <MoreOutlined className="muted" />
          </div>
        )}

        <div className="conv-list">
          {section === 'library' ? (
            <LibraryNav agents={agents.filter((a) => !a.hidden)} scope={libraryScope} onScope={onLibraryScope} />
          ) : section === 'agents' ? (
            <>
              {agents.filter((a) => !a.hidden).length === 0 && (
                <button className="conv-create-first" onClick={onAddAgent}>
                  <span className="plus"><PlusOutlined /></span>
                  <span>
                    <span className="title">{t('conv.createFirst')}</span>
                    <span className="hint">{t('conv.createFirstHint')}</span>
                  </span>
                </button>
              )}

              {(() => {
                // 按「任务集合」归类：任务是这一栏的分组标题，助手排在所属任务下面。
                // 任务按创建时间排（稳定，不会因为最后更新时间乱跳）；一个助手只出现在第一个包含它的任务里。
                const claimed = new Set<string>();
                const ordered = [...channels].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
                const blocks = ordered
                  .map((c) => {
                    const list = rest.filter((a) => c.members.includes(a.id) && !claimed.has(a.id));
                    list.forEach((a) => claimed.add(a.id));
                    return { c, list: pinnedFirst(list) };
                  })
                  .filter((b) => b.list.length > 0);
                const ungrouped = pinnedFirst(rest.filter((a) => !claimed.has(a.id)));
                return (
                  <>
                    {blocks.map(({ c, list }) => {
                      const closed = groupClosed[c.id] === true;
                      return (
                        <div key={c.id} className="task-group">
                          <div className={`task-group-head ${closed ? 'closed' : ''}`} onClick={() => setGroupClosed((m) => ({ ...m, [c.id]: !closed }))}>
                            <DownOutlined className="chev" />
                            <span className="task-group-name">{c.name}</span>
                            <span className="task-group-count">{t('conv.agentCount', { n: list.length })}</span>
                            <Tooltip title={t('channel.openTask')}>
                              <button className="task-group-open" onClick={(e) => { e.stopPropagation(); onSelectChannel(c.id); }}><ExportOutlined /></button>
                            </Tooltip>
                          </div>
                          {!closed && list.map(renderAgent)}
                        </div>
                      );
                    })}
                    {ungrouped.length > 0 && (
                      <div>
                        {blocks.length > 0 && <div className="conv-group-title">{t('agent.menu.noTask')}</div>}
                        {ungrouped.map(renderAgent)}
                      </div>
                    )}
                  </>
                );
              })()}

              {hidden.length > 0 && (
                <div className="conv-hidden">
                  <button className="conv-hidden-toggle" onClick={() => setHiddenOpen((v) => !v)}>
                    <EyeInvisibleOutlined /> {t('sidebar.hidden')}（{hidden.length}）
                    <DownOutlined className={hiddenOpen ? '' : 'closed'} />
                  </button>
                  {hiddenOpen && hidden.map(renderAgent)}
                </div>
              )}

              {visible.length === 0 && agents.length > 0 && <div className="muted" style={{ padding: 20, textAlign: 'center' }}>{t('conv.empty')}</div>}
            </>
          ) : (
            <>
              <button className="conv-create-first" onClick={onCreateChannel}>
                <span className="plus"><PlusOutlined /></span>
                <span>
                  <span className="title">{t('channel.createFirst')}</span>
                  <span className="hint">{t('channel.createFirstHint')}</span>
                </span>
              </button>
              {shownChannels.length === 0 && <div className="muted" style={{ padding: 20, textAlign: 'center' }}>{t('channel.empty')}</div>}
              {shownChannels.map((c) => (
                <div key={c.id} className={`conv-item channel-item ${c.id === selectedChannelId ? 'active' : ''}`} onClick={() => onSelectChannel(c.id)}>
                  <div className="avatar"><div className="avatar-geo" style={{ background: '#8b6cf6', borderRadius: '30%' }}>{c.name.slice(0, 1)}</div></div>
                  <div className="conv-title">
                    {c.name}
                    {c.members.length > 0 && <span className="muted" style={{ marginLeft: 6, fontSize: 11 }}>{c.members.length} 人</span>}
                  </div>
                  <div className="conv-time">{fmtTime(c.updatedAt)}</div>
                  <div className="conv-preview">{c.title || c.description || t('channel.general')}</div>
                </div>
              ))}
            </>
          )}
        </div>
      </aside>
      )}
    </div>
  );
}

function Icon({ k, active, onIcon, title, children }: { k: IconKey; active: IconKey | null; onIcon: (k: IconKey | null) => void; title: string; children: React.ReactNode }) {
  return (
    <Tooltip title={title} placement="right">
      <button className={`rail-btn ${active === k ? 'active' : ''}`} aria-label={title} onClick={() => onIcon(k === 'drivers' ? k : active === k ? null : k)}>{children}</button>
    </Tooltip>
  );
}

function LibraryNav({ agents, scope, onScope }: { agents: AgentView[]; scope: LibraryScope; onScope: (s: LibraryScope) => void }) {
  const t = useT();
  const on = (s: LibraryScope) => s.kind === scope.kind && (s.kind !== 'agent' || (scope.kind === 'agent' && s.agentId === scope.agentId));
  return (
    <div className="library-nav">
      <button className={`library-nav-item ${on({ kind: 'all' }) ? 'active' : ''}`} onClick={() => onScope({ kind: 'all' })}>
        <FolderOutlined /> <span>{t('library.all')}</span>
      </button>
      <button className={`library-nav-item ${on({ kind: 'recent' }) ? 'active' : ''}`} onClick={() => onScope({ kind: 'recent' })}>
        <ClockCircleOutlined /> <span>{t('library.recent')}</span>
      </button>
      <button className={`library-nav-item ${on({ kind: 'unfiled' }) ? 'active' : ''}`} onClick={() => onScope({ kind: 'unfiled' })}>
        <InboxOutlined /> <span>{t('library.unfiled')}</span>
      </button>
      <div className="library-group">{t('library.agents')}</div>
      {agents.map((a) => (
        <button key={a.id} className={`library-nav-item agent ${on({ kind: 'agent', agentId: a.id }) ? 'active' : ''}`} onClick={() => onScope({ kind: 'agent', agentId: a.id })}>
          <span className="lib-avatar" style={{ background: avatarColor(a.id) }}>{a.name.slice(0, 1)}</span>
          <span>{a.name}</span>
        </button>
      ))}
      {agents.length === 0 && <div className="muted" style={{ padding: '8px 12px' }}>{t('conv.noAgents')}</div>}
    </div>
  );
}