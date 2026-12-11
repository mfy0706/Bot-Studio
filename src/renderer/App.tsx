import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as AntApp, Button, ConfigProvider, Drawer, Input, Modal, theme } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import enUS from 'antd/locale/en_US';
import type { AgentConfig, AgentTemplate, AgentView, Channel, ChannelMessage, ChatItem, LibraryItem, PendingItem, PipelineView, Routine, Settings, StudioEvent, Thread } from '@shared/types';
import { api, errorText } from './api';
import { getLocale, setLocale, useT } from './i18n';
import { TopBar, type TopView } from './components/TopBar';
import { BrowserPanel } from './components/BrowserPanel';
import { installBrowserAgent, MAX_BROWSER_PAGES, OWNER_PAGE, pickEvictable } from './browserAgent';
import { ConversationList, type IconKey, type SideSection, type LibraryScope } from './components/ConversationList';
import { ChannelView } from './components/ChannelView';
import { QueuePage } from './components/QueuePage';
import { UsagePage } from './components/UsagePage';
import { ChannelCreateDialog } from './components/ChannelCreateDialog';
import { LibraryView } from './components/LibraryView';
import { ChatView } from './components/ChatView';
import { RightPanel, type PanelTab } from './components/RightPanel';
import { AgentSettings } from './components/AgentSettings';
import { SettingsPage, type SettingsTab } from './components/SettingsPage';
import { WorkflowPage } from './components/WorkflowPage';
import { SchedulePage } from './components/SchedulePage';

import { PluginsPanel } from './components/PluginsPanel';
import { CreateAgentView } from './components/CreateAgentView';
import { OnboardingWizard } from './components/OnboardingWizard';
import { APP_VERSION } from './version';

const VERSION = APP_VERSION;

/** 同一个聊天条目的两个版本里取较新的：updatedAt 是后端每次修改打的时间戳，都没有就退回 at。
 *  快照与实时事件赛跑时靠它裁决——旧快照不能把刚清空的流式气泡盖回满文本（0.3.21 修"回答显示两遍"）。 */
const newerItem = (a: ChatItem, b: ChatItem): ChatItem => ((b.updatedAt ?? b.at) > (a.updatedAt ?? a.at) ? b : a);

export function App() {
  const [mode, setMode] = useState<'dark' | 'light'>('dark');

  useEffect(() => {
    const apply = (raw: Settings['theme'] | undefined) => {
      const light = raw === 'light' || (raw === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches);
      setMode(light ? 'light' : 'dark');
      document.documentElement.dataset.theme = light ? 'light' : 'dark';
    };
    void api.call<Settings>('settings.get')
      .then((s) => {
        apply(s.theme);
        if (s.logoColor) document.documentElement.style.setProperty('--logo-color', s.logoColor);
        if (s.bubbleColor) document.documentElement.style.setProperty('--bubble', s.bubbleColor);
      })
      .catch(() => {});
    const onTheme = (e: Event) => apply((e as CustomEvent).detail as Settings['theme']);
    window.addEventListener('bot-theme', onTheme);
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onMq = () => {
      void api.call<Settings>('settings.get').then((s) => { if (s.theme === 'system') apply('system'); }).catch(() => {});
    };
    mq.addEventListener('change', onMq);
    return () => {
      window.removeEventListener('bot-theme', onTheme);
      mq.removeEventListener('change', onMq);
    };
  }, []);

  return (
    <ConfigProvider
      locale={getLocale() === 'en' ? enUS : zhCN}
      theme={{
        algorithm: mode === 'light' ? theme.defaultAlgorithm : theme.darkAlgorithm,
        // antd 的 token 必须给具体色值：给 var(--x) 它解析不了，浮层会变半透明
        token: mode === 'light'
          ? { colorPrimary: '#8b6cf6', borderRadius: 8, fontSize: 14, colorBgContainer: '#ffffff', colorBgElevated: '#ffffff', colorBgLayout: '#f6f6f9', colorBorder: 'rgba(0,0,0,0.10)', colorBorderSecondary: 'rgba(0,0,0,0.06)', colorText: '#1c1c24', colorTextSecondary: '#55555f' }
          : { colorPrimary: '#8b6cf6', borderRadius: 8, fontSize: 14, colorBgContainer: '#24242d', colorBgElevated: '#2a2a35', colorBgLayout: '#101015', colorBorder: 'rgba(255,255,255,0.16)', colorBorderSecondary: 'rgba(255,255,255,0.10)', colorText: '#eaeaf2', colorTextSecondary: '#9b9bab' },
        components: mode === 'light'
          ? { Layout: { siderBg: '#ffffff', headerBg: '#ffffff', bodyBg: '#f6f6f9' }, Modal: { contentBg: '#ffffff', headerBg: '#ffffff' }, Drawer: { colorBgElevated: '#ffffff' } }
          : { Layout: { siderBg: '#1a1a22', headerBg: '#1a1a22', bodyBg: '#101015' }, Modal: { contentBg: '#24242d', headerBg: '#24242d' }, Drawer: { colorBgElevated: '#24242d' } },
      }}
    >
      <AntApp>
        <AppShell />
      </AntApp>
    </ConfigProvider>
  );
}

function AppShell() {
  const { message } = AntApp.useApp();
  const tt = useT();
  const [view, setView] = useState<TopView>('chat');
  const [agents, setAgents] = useState<AgentView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [threadsByAgent, setThreadsByAgent] = useState<Record<string, Thread[]>>({});
  const [threadId, setThreadId] = useState<string | null>(null);
  const [chat, setChat] = useState<ChatItem[]>([]);
  /** 当前聊天范围（助手:线程）：快照合并时区分"同范围合并"和"换范围整体替换" */
  const chatScopeRef = useRef<string>('');
  const [pending, setPending] = useState<PendingItem[]>([]);
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [settings, setSettings] = useState<(Settings & { automationRunning?: boolean; automationTokenFile?: string }) | null>(null);
  const [pipeline, setPipeline] = useState<PipelineView | null>(null);
  const [templates, setTemplates] = useState<AgentTemplate[]>([]);
  const [section, setSection] = useState<SideSection>('agents');
  const [channels, setChannels] = useState<Channel[]>([]);
  const [channelId, setChannelId] = useState<string | null>(null);
  const [messagesByChannel, setMessagesByChannel] = useState<Record<string, ChannelMessage[]>>({});
  const [channelCreateOpen, setChannelCreateOpen] = useState(false);
  const [libraryScope, setLibraryScope] = useState<LibraryScope>({ kind: 'all' });
  const [libraryQuery, setLibraryQuery] = useState('');
  const [libraryItems, setLibraryItems] = useState<LibraryItem[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [pendingChannelMember, setPendingChannelMember] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AgentView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [panelTab, setPanelTab] = useState<PanelTab | null>(null);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  /** 浏览器面板只在需要时挂载一次，之后一直留在后台；只有点浏览器按钮才把它显示出来 */
  const [browserMounted, setBrowserMounted] = useState(false);
  /** 浏览器按助手分页：每页一个助手（OWNER_PAGE = 老板自己那页） */
  const [browserTabs, setBrowserTabs] = useState<string[]>([]);
  const [browserActive, setBrowserActive] = useState<string | null>(null);
  /** 输入框草稿：按 助手+对话 分开存，切视图/重挂载都不会丢 */
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  // 助手要用浏览器时：装好执行器，并给它开一页（每个助手一页，互不抢页面）
  useEffect(() => {
    const off = installBrowserAgent();
    const onOpen = (e: Event) => {
      const id = (e as CustomEvent<{ agentId?: string } | undefined>).detail?.agentId;
      if (!id) return;
      setBrowserTabs((prev) => {
        if (prev.includes(id)) return prev;
        if (prev.length < MAX_BROWSER_PAGES) return [...prev, id];
        // 满了：淘汰最久没用、且此刻不在执行操作的那一页；都在忙就先不给，让它超时后如实报错
        const victim = pickEvictable(prev, id);
        return victim ? [...prev.filter((x) => x !== victim), id] : prev;
      });
      setBrowserActive(id);
      setBrowserMounted(true);
    };
    window.addEventListener('studio:open-browser', onOpen);
    return () => {
      off();
      window.removeEventListener('studio:open-browser', onOpen);
    };
  }, []);
  const [editing, setEditing] = useState<AgentConfig | 'new' | 'new-bot' | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  void setSettingsOpen;
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const current = useMemo(() => agents.find((a) => a.id === selectedId) ?? null, [agents, selectedId]);
  const currentChannel = useMemo(() => channels.find((c) => c.id === channelId) ?? null, [channels, channelId]);
  const currentThreads = selectedId ? threadsByAgent[selectedId] ?? [] : [];

  useEffect(() => {
    if (settings?.locale && settings.locale !== getLocale()) setLocale(settings.locale);
  }, [settings?.locale]);

  const refreshAgents = useCallback(async (preferId?: string) => {
    try {
      const list = await api.call<AgentView[]>('agents.list');
      setAgents(list);
      setSelectedId((prev) => (preferId && list.some((a) => a.id === preferId) ? preferId : prev && list.some((a) => a.id === prev && !a.hidden) ? prev : (list.find((a) => !a.hidden)?.id ?? null)));
      setLoadErr(null);
      const entries = await Promise.all(list.map(async (a) => [a.id, await api.call<Thread[]>('threads.list', a.id)] as const));
      setThreadsByAgent(Object.fromEntries(entries));
    } catch (e) {
      setLoadErr(errorText(e));
    }
  }, []);

  const refreshTemplates = useCallback(async () => {
    try {
      setTemplates(await api.call<AgentTemplate[]>('templates.list'));
    } catch {
      setTemplates([]);
    }
  }, []);

  const refreshChannels = useCallback(async () => {
    try {
      const list = await api.call<Channel[]>('channels.list');
      setChannels(list);
      setChannelId((prev) => (prev && list.some((c) => c.id === prev) ? prev : (list[0]?.id ?? null)));
    } catch (e) {
      setLoadErr(errorText(e));
    }
  }, []);

  const refreshLibrary = useCallback(async (scope: LibraryScope, q: string) => {
    setLibraryLoading(true);
    try {
      const list = await api.call<LibraryItem[]>('library.list', {
        agentId: scope.kind === 'agent' ? scope.agentId : undefined,
        q,
        // 所有文件=含已归档；未归档/最近=只看未归档
        scope: scope.kind === 'all' ? 'all' : 'active',
        sort: scope.kind === 'recent' ? 'recent' : 'name',
        limit: 1000,
      });
      setLibraryItems(list);
    } catch (e) {
      message.error(errorText(e));
      setLibraryItems([]);
    } finally {
      setLibraryLoading(false);
    }
  }, [message]);

  const refreshChannelMessages = useCallback(async (id: string | null) => {
    if (!id) return;
    try {
      const list = await api.call<ChannelMessage[]>('channels.messages', id, 200);
      // 按任务分开存：切到另一个任务时不会先闪出上一个任务的消息
      setMessagesByChannel((m) => ({ ...m, [id]: list }));
    } catch (e) {
      message.error(errorText(e));
    }
  }, [message]);

  const refreshThreads = useCallback(async (agentId: string) => {
    try {
      const list = await api.call<Thread[]>('threads.list', agentId);
      setThreadsByAgent((m) => ({ ...m, [agentId]: list }));
      setThreadId((prev) => (prev && list.some((x) => x.id === prev) ? prev : (list[0]?.id ?? null)));
    } catch (e) {
      message.error(errorText(e));
    }
  }, [message]);

  const refreshSelected = useCallback(async (agentId: string | null, tid: string | null) => {
    if (!agentId) return;
    try {
      const [items, pend, rou] = await Promise.all([
        api.call<ChatItem[]>('chat.items', agentId, tid ?? undefined),
        api.call<PendingItem[]>('pending.list', agentId),
        api.call<Routine[]>('routines.list', agentId),
      ]);
      // 快照与实时事件合并（按 id 去重），不是整个覆盖：
      // 快照在拉取期间，回合可能已经往本地推了流式气泡/工具项；整个覆盖会把它们弄丢，
      // 丢掉的项目后续只有"更新"事件（按 id 找不到就跳过）——整个回答就再也不显示了。
      // 换了助手/线程时整体替换（prev 还是上一个范围的内容，不能混进来）。
      const scope = `${agentId}:${tid ?? ''}`;
      setChat((prev) => {
        if (chatScopeRef.current !== scope) {
          chatScopeRef.current = scope;
          return items;
        }
        // 快照与实时事件合并：按 id 合并，同一个 id 谁新听谁（updatedAt 裁决）。
        // 整个覆盖会把快照拉取期间推来的流式气泡/工具项弄丢；
        // 但也不能让旧快照盖过新事件——快照在回合结算前取的、结算后才应用，
        // 会把刚清空的气泡用满文本盖回去，跟实时补推的落库消息凑成"两遍相同内容"。
        const map = new Map(prev.map((x) => [x.id, x] as const));
        for (const x of items) map.set(x.id, map.has(x.id) ? newerItem(map.get(x.id)!, x) : x);
        return [...map.values()].sort((a, b) => a.at.localeCompare(b.at));
      });
      setPending(pend);
      setRoutines(rou);
    } catch (e) {
      message.error(errorText(e));
    }
  }, [message]);

  const refreshSettings = useCallback(async () => {
    try {
      const s = await api.call<Settings & { automationRunning?: boolean }>('settings.get');
      setSettings(s);
      window.dispatchEvent(new CustomEvent('bot-theme', { detail: s.theme }));
      if (s.logoColor) document.documentElement.style.setProperty('--logo-color', s.logoColor);
      if (s.bubbleColor) document.documentElement.style.setProperty('--bubble', s.bubbleColor);
    } catch (e) {
      setLoadErr(errorText(e));
    }
  }, []);

  const refreshPipeline = useCallback(async () => {
    try {
      setPipeline(await api.call<PipelineView>('pipeline.status'));
    } catch (e) {
      setPipeline({ outcome: 'error', error: errorText(e), stages: [], pending: null, waivers: [], ohmygame: '' });
    }
  }, []);

  useEffect(() => {
    void refreshAgents();
    void refreshSettings();
    void refreshPipeline();
    void refreshTemplates();
    void refreshChannels();
    // 自检用：#view=plugins 直接打开某页，#panel=queue 之类直接打开右栏
    const h = new URLSearchParams(location.hash.replace(/^#/, ''));
    const v = h.get('view');
    if (v === 'drivers') { setView('settings'); setSettingsTab('providers'); return; }
    if (v === 'plugins' || v === 'workflow' || v === 'schedule' || v === 'settings') setView(v);
    if (v === 'browser') {
      setBrowserMounted(true);
      setBrowserTabs((prev) => (prev.length ? prev : [OWNER_PAGE]));
      setBrowserActive((prev) => prev ?? OWNER_PAGE);
      setView('browser');
    }
    if (h.get('section') === 'channels') setSection('channels');
    if (h.get('section') === 'library') setSection('library');
    if (h.get('agent')) {
      setSection('agents');
      setSelectedId(h.get('agent'));
      setThreadId(null);
    }
    if (h.get('new') === 'channel') setChannelCreateOpen(true);
    if (h.get('channel')) {
      setSection('channels');
      setChannelId(h.get('channel'));
    }
    const p = h.get('panel');
    if (p) setPanelTab(p as PanelTab);
  }, [refreshAgents, refreshSettings, refreshPipeline, refreshTemplates, refreshChannels]);

  useEffect(() => {
    void refreshChannelMessages(channelId);
  }, [channelId, refreshChannelMessages]);

  useEffect(() => {
    if (section === 'library') void refreshLibrary(libraryScope, libraryQuery);
  }, [section, libraryScope, libraryQuery, refreshLibrary]);

  useEffect(() => {
    void refreshSelected(selectedId, threadId);
  }, [selectedId, threadId, refreshSelected]);

  useEffect(() => {
    return api.onEvent((evt: StudioEvent) => {
      switch (evt.type) {
        case 'agents-changed':
          setAgents(evt.agents);
          setSelectedId((prev) => (prev && evt.agents.some((a) => a.id === prev && !a.hidden) ? prev : (evt.agents.find((a) => !a.hidden)?.id ?? null)));
          break;
        case 'chat-item':
          if (evt.agentId === selectedId) setChat((c) => {
            const i = c.findIndex((x) => x.id === evt.item.id);
            if (i < 0) return [...c, evt.item];
            return newerItem(c[i], evt.item) === evt.item ? c.map((x, j) => (j === i ? evt.item : x)) : c;
          });
          break;
        case 'chat-item-updated':
          // 找不到就插入（不是跳过）：初推事件若被快照竞态吃掉，后续更新还能把气泡救回来；
          // 找得到就按 updatedAt 裁决，防止乱序事件把新的盖旧
          if (evt.agentId === selectedId) setChat((c) => {
            const i = c.findIndex((x) => x.id === evt.item.id);
            if (i < 0) return [...c, evt.item];
            return newerItem(c[i], evt.item) === evt.item ? c.map((x, j) => (j === i ? evt.item : x)) : c;
          });
          break;
        case 'pending-changed':
          setPending((p) => [...p.filter((x) => x.agentId !== evt.agentId), ...evt.pending]);
          break;
        case 'routines-changed':
          if (evt.agentId === selectedId) setRoutines(evt.routines);
          break;
        case 'threads-changed':
          void refreshThreads(evt.agentId);
          break;
        case 'pipeline-changed':
          void refreshPipeline();
          break;
        case 'channels-changed':
          setChannels(evt.channels);
          setChannelId((prev) => (prev && evt.channels.some((c) => c.id === prev) ? prev : (evt.channels[0]?.id ?? null)));
          break;
        case 'channel-message':
          // 不管当前选的是不是这个任务都收进自己的桶里，切回去时立刻能看到
          setMessagesByChannel((map) => {
            const list = map[evt.channelId] ?? [];
            if (list.some((m) => m.id === evt.message.id)) return map;
            return { ...map, [evt.channelId]: [...list, evt.message] };
          });
          break;
        default:
          break;
      }
    });
  }, [selectedId, refreshPipeline, refreshThreads]);

  const err = (e: unknown) => message.error(errorText(e));

  const onAgentAction = async (key: string, a: AgentView) => {
    try {
      if (key === 'pin') await api.call('agents.update', a.id, { pinned: !a.pinned });
      else if (key === 'unread') await api.call('agents.update', a.id, { unread: !a.unread });
      else if (key === 'mute') await api.call('agents.update', a.id, { muted: !a.muted });
      else if (key === 'hide') await api.call('agents.update', a.id, { hidden: !a.hidden });
      else if (key === 'edit') setEditing(agents.find((x) => x.id === a.id) ?? null);
      else if (key === 'duplicate') {
        const copy = await api.call<AgentConfig>('agents.duplicate', a.id);
        await refreshAgents(copy.id);
        message.success(tt('agent.menu.duplicated'));
        return;
      } else if (key === 'openWindow') {
        await api.openAgentWindow(a.id);
        return;
      } else if (key === 'newThread') {
        const th = await api.call<Thread>('threads.create', a.id, tt('app.newThread'));
        await refreshThreads(a.id);
        setSection('agents');
        setSelectedId(a.id);
        setThreadId(th.id);
        return;
      } else if (key === 'delete') {
        setDeleteTarget(a);
        return;
      } else if (key === 'move:new') {
        setPendingChannelMember(a.id);
        setChannelCreateOpen(true);
        return;
      } else if (key.startsWith('move:')) {
        const cid = key.slice(5);
        if (!cid) {
          // "未加入任务"：从所有任务里移除；某任务只剩它一个成员时跳过（任务不能空）
          let skipped = 0;
          for (const c of channels.filter((x) => x.members.includes(a.id))) {
            if (c.members.length <= 1) {
              skipped += 1;
              continue;
            }
            await api.call('channels.update', c.id, { members: c.members.filter((x) => x !== a.id) });
          }
          await refreshChannels();
          if (skipped > 0) message.warning(tt('agent.menu.taskNeedsOne'));
        } else {
          const c = channels.find((x) => x.id === cid);
          if (!c) throw new Error('任务不存在');
          if (!c.members.includes(a.id)) {
            await api.call('channels.update', c.id, { members: [...c.members, a.id] });
            await refreshChannels();
            message.success(tt('agent.menu.movedTo', { name: c.name }));
          }
        }
        return;
      }
      await refreshAgents();
    } catch (e) {
      err(e);
    }
  };

  const deleteThread = async (agentId: string, threadId: string) => {
    try {
      const list = await api.call<Thread[]>('threads.delete', threadId);
      setThreadsByAgent((m) => ({ ...m, [agentId]: list }));
      setThreadId((prev) => (prev === threadId ? (list[0]?.id ?? null) : prev));
      message.success(tt('thread.deleted'));
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const select = (agentId: string, tid: string) => {
    setSelectedId(agentId);
    // 不管当前在浏览器/设置/日程/插件/沟通哪个页面，点左侧助手都回到聊天看它
    setSection('agents');
    setView('chat');
    setSettingsTab(null);
    if (tid) setThreadId(tid);
    else setThreadId(threadsByAgent[agentId]?.[0]?.id ?? null);
  };
  const newThread = async () => {
    if (!selectedId) return;
    try {
      await api.call('threads.create', selectedId, tt('app.newThread'));
      await refreshThreads(selectedId);
      setThreadId((threadsByAgent[selectedId]?.at(-1)?.id) ?? null);
    } catch (e) {
      err(e);
    }
  };
  const send = async (text: string, attachments?: string[], front?: boolean) => {
    if (!selectedId || (!text.trim() && !attachments?.length)) return;
    try {
      await api.call('chat.send', { recipientAgentIds: [selectedId], threadId: threadId ?? undefined, text, expectsReply: true, attachments, front });
      // 立即把刚发出去的消息显示出来（后端不会为"自己发的消息"推 chat-item）
      await refreshSelected(selectedId, threadId);
    } catch (e) {
      err(e);
    }
  };
  const respond = async (requestId: string, resp: Record<string, unknown>) => {
    try {
      await api.call('pending.respond', requestId, resp);
    } catch (e) {
      err(e);
    }
  };
  const iconToTab: Partial<Record<IconKey, PanelTab | 'workflow' | 'schedule' | 'plugins' | 'global'>> = { agents: 'agent', channels: 'agent', library: 'agent', workflow: 'workflow', schedule: 'schedule', plugins: 'plugins', routines: 'routines', terminal: 'terminal', global: 'global' };
  const activeIcon: IconKey | null = view === 'settings' ? 'drivers' : view === 'browser' ? 'browser' : view === 'workflow' ? 'workflow' : view === 'schedule' ? 'schedule' : view === 'plugins' ? 'plugins' : view === 'queue' ? 'queue' : view === 'usage' ? 'usage' : panelTab ? ({ queue: 'queue', terminal: 'terminal', routines: 'routines', agent: 'agents', agentSettings: 'agents' } as Record<PanelTab, IconKey>)[panelTab] : null;
  const onIcon = (k: IconKey | null) => {
    if (!k) {
      // 再点一次队列图标：从队列整页退回聊天
      if (view === 'queue') setView('chat');
      return setPanelTab(null);
    }
    // 「驱动与模型」= 服务商：整页显示，不用右侧窄面板
    if (k === 'drivers') { setView('settings'); setSettingsTab('providers'); setPanelTab(null); return; }
    if (k === 'browser') {
      setBrowserMounted(true);
      // 没有任何助手在用浏览器时，先给老板开自己那一页，别让他看到空白
      setBrowserTabs((prev) => (prev.length ? prev : [OWNER_PAGE]));
      setBrowserActive((prev) => prev ?? OWNER_PAGE);
      setView('browser');
      setPanelTab(null);
      return;
    }
    // 队列：整页看所有助手的队列，能自己选人；右侧窄面板还可以单独开某个助手的队列
    if (k === 'queue') { setView('queue'); setPanelTab(null); return; }
    if (k === 'usage') { setView('usage'); setPanelTab(null); return; }
    const target = iconToTab[k];
    if (!target) return setPanelTab(null);
    if (target === 'workflow') return setView('workflow');
    if (target === 'schedule') return setView('schedule');
    if (target === 'plugins') return setView('plugins');
    if (target === 'global') return setView('settings');
    setView('chat');
    setPanelTab(target);
  };

  const onSection = (s: SideSection) => {
    setSection(s);
    setView('chat');
    setPanelTab(null);
    if (s === 'channels' && !channelId) void refreshChannels();
  };

  const showChat = view === 'chat';
  const showPanel = showChat && panelTab !== null;
  // 工作流 / 插件是整页视图：左侧只留图标条，不显示任务栏
  // 沟通记录页也保留助手列表：老板在上面看完对话，点任意助手就能直接回到聊天
  const compactLeft = view === 'workflow' || view === 'plugins' || view === 'schedule' || view === 'settings' || view === 'queue' || view === 'usage';

  return (
    <div className="app">
      <TopBar locale={getLocale()} onLocale={(l) => { setLocale(l); void api.call('settings.set', { locale: l }).catch(err); }} version={VERSION} agents={agents.map((a) => ({ id: a.id, name: a.name }))} />
          <div className={`body ${showPanel ? 'with-panel' : ''} ${compactLeft ? 'compact-left' : ''}`}>
            <ConversationList
              compact={compactLeft}
              section={section}
              onSection={onSection}
              agents={agents}
              channels={channels}
              pending={pending}
              threadsByAgent={threadsByAgent}
              selectedAgentId={selectedId}
              selectedThreadId={threadId}
              selectedChannelId={channelId}
              onSelect={select}
              onSelectChannel={(id) => { setSection('channels'); setView('chat'); setChannelId(id); }}
              onAddAgent={() => setEditing('new')}
              onAddBot={() => setEditing('new-bot')}
              onAgentAction={(k, a) => void onAgentAction(k, a)}
              onDeleteThread={(agentId, threadId) => void deleteThread(agentId, threadId)}
              onCreateChannel={() => setChannelCreateOpen(true)}
              libraryScope={libraryScope}
              onLibraryScope={setLibraryScope}
              libraryQuery={libraryQuery}
              onLibraryQuery={setLibraryQuery}
              activeIcon={activeIcon}
              onIcon={onIcon}
            />
            {/* 浏览器只挂一次，之后留在后台：助手用它时不抢页面，老板点浏览器按钮才显示 */}
            {browserMounted && (
              <div className={`browser-host ${view === 'browser' ? 'on' : 'bg'}`} aria-hidden={view !== 'browser'}>
                <BrowserPanel
                  tabs={browserTabs}
                  active={browserActive}
                  agents={agents.map((a) => ({ id: a.id, name: a.name }))}
                  expanded={view === 'browser'}
                  onActive={setBrowserActive}
                  onClose={(id) => setBrowserTabs((prev) => prev.filter((x) => x !== id))}
                  onOpenMine={() => {
                    setBrowserTabs((prev) => (prev.includes(OWNER_PAGE) ? prev : [...prev, OWNER_PAGE]));
                    setBrowserActive(OWNER_PAGE);
                  }}
                />
              </div>
            )}
            {view === 'browser' ? null : view === 'workflow' ? (
              <WorkflowPage onBack={() => setView('chat')} />
            ) : view === 'queue' ? (
              <QueuePage
                agents={agents}
                initialAgentId={selectedId}
                onBack={() => setView('chat')}
                onPause={(id, v) => { void api.call('queue.pause', id, v).then(() => refreshAgents()).catch(err); }}
              />
            ) : view === 'usage' ? (
              <UsagePage agents={agents} onBack={() => setView('chat')} />
            ) : view === 'schedule' ? (
              <SchedulePage
                agents={agents}
                onBack={() => setView('chat')}
                onNeedAgent={() => { setView('chat'); setSection('agents'); setEditing('new'); }}
              />
            ) : view === 'settings' ? (
              <SettingsPage
                settings={settings}
                initialTab={settingsTab}
                agents={agents}
                onSaved={() => void refreshSettings()}
                onBack={() => setView('chat')}
                onOpenSchedule={() => setView('schedule')}
              />
            ) : view === 'plugins' ? (
              <PluginsPanel />
            ) : section === 'library' ? (
              <LibraryView
                items={libraryItems}
                loading={libraryLoading}
                scope={libraryScope}
                agents={agents.map((a) => ({ id: a.id, name: a.name }))}
                onReload={() => void refreshLibrary(libraryScope, libraryQuery)}
              />
            ) : section === 'channels' ? (
              currentChannel ? (
                <ChannelView
                  channel={currentChannel}
                  agents={agents}
                  routines={routines}
                  messages={messagesByChannel[currentChannel.id] ?? []}
                  onChanged={(c) => setChannels((list) => list.map((x) => (x.id === c.id ? c : x)))}
                  onMessagesReset={() => setMessagesByChannel((m) => ({ ...m, [currentChannel.id]: [] }))}
                  onReload={() => void refreshChannelMessages(currentChannel.id)}
                />
              ) : (
                <section className="main channel-view"><div className="chat-head"><span className="name">{tt('channel.new')}</span></div>
                  <div className="chat-scroll"><div className="channel-empty"><p>{tt('channel.none')}</p><Button type="primary" onClick={() => setChannelCreateOpen(true)}>{tt('channel.createFirst')}</Button></div></div>
                </section>
              )
            ) : editing === 'new' || editing === 'new-bot' || agents.length === 0 ? (
              settings?.onboarded || agents.length > 0 || settings?.directBaseUrl ? (
                <CreateAgentView
                  templates={templates}
                  kind={editing === 'new-bot' ? 'bot' : 'assistant'}
                  defaults={{ provider: settings?.defaultProvider ?? 'direct', model: settings?.defaultModel ?? '' }}
                  empty={agents.length === 0}
                  onCreated={(a) => {
                    setEditing(null);
                    void refreshAgents(a.id);
                  }}
                  onCancel={agents.length > 0 ? () => setEditing(null) : undefined}
                />
              ) : (
                <OnboardingWizard
                  onDone={(a) => {
                    void api.call('settings.set', { onboarded: true });
                    setEditing(null);
                    void refreshAgents(a.id);
                    void refreshSettings();
                  }}
                  onSkip={() => {
                    void api.call('settings.set', { onboarded: true }).then(() => refreshSettings());
                  }}
                />
              )
            ) : (
              <ChatView
                key={`${selectedId ?? 'none'}:${threadId ?? ''}`}
                agent={current}
                items={chat}
                pending={pending.filter((p) => p.agentId === selectedId)}
                panelOpen={showPanel}
                onTogglePanel={() => setPanelTab((p) => (p ? null : 'queue'))}
                onComposerPlus={() => setPanelTab('agent')}
                onNewThread={() => void newThread()}
                onSend={send}
                onRespond={respond}
                onInterrupt={() => void api.call<{ interrupted: boolean }>('chat.interrupt', selectedId).then((r) => {
                  if (r?.interrupted) message.success(tt('chat.interrupted', { name: current?.name ?? '' }));
                }).catch(err)}
                onAccess={(access) => {
                  void api.call('agents.update', selectedId, { access }).then(() => refreshAgents()).catch(err);
                }}
                draft={drafts[`${selectedId ?? ''}:${threadId ?? ''}`] ?? ''}
                onDraft={(v) => {
                  const k = `${selectedId ?? ''}:${threadId ?? ''}`;
                  setDrafts((m) => ({ ...m, [k]: v }));
                }}
              />
            )}
            {showPanel && (
              <RightPanel
                tab={panelTab!}
                onTab={setPanelTab}
                onClose={() => setPanelTab(null)}
                agent={current}
                routines={routines}
                onPause={(v) => void api.call('queue.pause', selectedId, v).catch(err)}
                onAgentSaved={() => { void refreshAgents(); void refreshThreads(selectedId!); }}
              />
            )}
          </div>

        <Modal
          title={tt('agent.settingsTitle')}
          open={editing !== null && editing !== 'new'}
          onCancel={() => setEditing(null)}
          footer={null}
          width={720}
          destroyOnHidden
        >
          {editing !== null && (
            <AgentSettings
              agent={editing === 'new' || editing === 'new-bot' ? null : editing}
              defaults={{ provider: settings?.defaultProvider ?? 'direct', model: settings?.defaultModel ?? '' }}
              onSaved={() => { setEditing(null); void refreshAgents(); void refreshThreads(selectedId ?? ''); }}
            />
          )}
        </Modal>

        <Modal
          title={tt('agent.menu.delete')}
          open={deleteTarget !== null}
          okText={tt('agent.menu.delete')}
          cancelText={tt('channel.cancel')}
          okButtonProps={{ danger: true, loading: deleting }}
          onCancel={() => (deleting ? undefined : setDeleteTarget(null))}
          onOk={async () => {
            if (!deleteTarget) return;
            setDeleting(true);
            try {
              await api.call('agents.delete', deleteTarget.id);
              setDeleteTarget(null);
              await refreshAgents();
              message.success(tt('agent.menu.deleted'));
            } catch (e) {
              message.error(errorText(e));
            } finally {
              setDeleting(false);
            }
          }}
          destroyOnHidden
        >
          {tt('agent.menu.deleteConfirm', { name: deleteTarget?.name ?? '' })}
        </Modal>

        <ChannelCreateDialog
          open={channelCreateOpen}
          agents={agents}
          initialMembers={pendingChannelMember ? [pendingChannelMember] : []}
          onClose={() => { setChannelCreateOpen(false); setPendingChannelMember(null); }}
          onCreated={(c) => {
            setChannels((list) => [c, ...list.filter((x) => x.id !== c.id)]);
            setSection('channels');
            setView('chat');
            setChannelId(c.id);
          }}
        />
        {loadErr && <div className="sys-row error" style={{ position: 'fixed', bottom: 12, left: 12, right: 12, zIndex: 50 }}>{loadErr}</div>}
    </div>
  );
}
