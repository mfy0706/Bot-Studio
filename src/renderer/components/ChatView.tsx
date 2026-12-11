import { useEffect, useMemo, useRef, useState, memo } from 'react';
import { App as AntApp, Button, Dropdown, Empty, Image, Input, Tooltip } from 'antd';
import {
  SendOutlined, StopOutlined, PlusOutlined, ColumnWidthOutlined, FileTextOutlined, RightOutlined, DownOutlined,
  LoadingOutlined, PictureOutlined, CloseOutlined, ThunderboltOutlined, SafetyOutlined, CheckOutlined, AppstoreAddOutlined, CopyOutlined, CheckCircleFilled, BulbOutlined,
  SearchOutlined, CodeOutlined, EditOutlined, GlobalOutlined, GithubOutlined, ApiOutlined,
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

/** 取思考的实时尾巴（Trae 式）：压成一行，只留末尾一截 */
const clipTail = (text: string, max = 60) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `…${flat.slice(-max)}` : flat;
};

/** 聊天区按回合组织：一轮 = 思考/正文段落/工具/待办按时间交织 + 正式回答。
 *  orphan = 没挂到回合的散件（理论上极少），就地渲染成时间线。 */
type Block =
  | { kind: 'item'; it: ChatItem }
  | { kind: 'orphan'; rows: ChatItem[] }
  | { kind: 'turn'; turnId: string; rows: ChatItem[]; final?: ChatItem };

/** 回合时间线的显示单元：思考/工具单行、正文段落平铺、todo 整份平铺、同类工具合并成计数组 */
type Disp =
  | { kind: 'row'; it: ChatItem }
  | { kind: 'para'; it: ChatItem }
  | { kind: 'todo'; it: ChatItem }
  | { kind: 'grp'; key: string; items: ChatItem[] };

/** 工具分组：连着跑的同kind工具合成一组（Trae 式「已读取 3 个文件 ›」） */
const GRP_OF: Record<string, string> = {
  read_file: 'read', list_dir: 'search', write_file: 'write', run_command: 'run',
  web_fetch: 'web', github_search: 'github', load_skill: 'skill',
};
const TEAM_TOOLS = new Set(['send_message', 'assign_task', 'review_task', 'interrupt_agent', 'read_teammate_message', 'team_status', 'ask_owner', 'hold_team', 'resume_team', 'submit_selfcheck', 'spawn_thread']);
const grpKey = (name: string) =>
  GRP_OF[name]
  ?? (name.startsWith('browser_') ? 'browser' : name.startsWith('mcp_') ? 'mcp' : TEAM_TOOLS.has(name) ? 'team' : `op:${name}`);

function displayRows(rows: ChatItem[]): Disp[] {
  const out: Disp[] = [];
  for (const r of rows) {
    if (r.kind === 'tool') {
      if (r.todos?.length) { out.push({ kind: 'todo', it: r }); continue; }
      const key = grpKey(r.toolName ?? '');
      const prev = out[out.length - 1];
      if (prev && prev.kind === 'grp' && prev.key === key) { prev.items.push(r); continue; }
      out.push({ kind: 'grp', key, items: [r] });
      continue;
    }
    if (r.kind === 'message') { out.push({ kind: 'para', it: r }); continue; }
    out.push({ kind: 'row', it: r });
  }
  return out;
}

export function ChatView({ agent, items, pending, panelOpen, onTogglePanel, onComposerPlus, onNewThread, onSend, onRespond, onInterrupt, onAccess, draft, onDraft }: Props) {
  const t = useT();
  const [stick, setStick] = useState(true);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [dragging, setDragging] = useState(false);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  /** 新手「下一步建议」卡片：每个用户只出现一次（点过/跳过就不再来） */
  const [guideOpen, setGuideOpen] = useState(() => !localStorage.getItem('bs.nextGuideDone'));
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
        if (!it.text?.trim()) continue; // 空的流式占位 / 已清空的段落
        if (it.turnId) {
          const g = ensure(it.turnId);
          // ci-text-* 是流式正文段：按时间交织在时间线里；msg-* 是正式回答（=最后一段），当回合收尾
          if (it.id.startsWith('ci-text-')) g.block.rows.push(it);
          else g.block.final = it;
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
          <Tooltip title={t('plugins.joinBtnHelp')}>
            <button className="plugin-join-btn" onClick={() => setPluginsOpen(true)}><AppstoreAddOutlined />{t('plugins.joinTitle')}</button>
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
        {blocks.length === 0 && (
          guideOpen ? (
            <div className="next-guide">
              <div className="ng-title">{t('chat.next.title')}</div>
              <div className="ng-step">✓ {t('chat.next.step1')}</div>
              <div className="ng-step">② {t('chat.next.step2')}</div>
              <div className="ng-step">③ {t('chat.next.step3')}</div>
              <div className="ng-actions">
                <Button type="primary" icon={<AppstoreAddOutlined />} onClick={() => { setGuideOpen(false); localStorage.setItem('bs.nextGuideDone', '1'); setPluginsOpen(true); }}>{t('chat.next.cta')}</Button>
                <button className="link-btn" onClick={() => { setGuideOpen(false); localStorage.setItem('bs.nextGuideDone', '1'); }}>{t('chat.next.later')}</button>
              </div>
            </div>
          ) : (
            <Empty className="center-empty" description={t('chat.empty', { name: agent.name })} />
          )
        )}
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
      <AgentPluginsModal agentId={agent.id} agentName={agent.name} agentDesc={`${agent.name} ${agent.description ?? ''}`} open={pluginsOpen} onClose={() => setPluginsOpen(false)} />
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

/** 回合块（Trae 式）：执行中头部显示「正在思考 <实时尾巴>」或「正在执行…」，完成后只剩「⏱ 任务耗时 Xm Ys」；
 *  时间线按时间顺序交织：思考行 / 正文段落 / 工具分组 / 待办行，正式回答平铺在最后。
 *  执行中自动展开（能看到实时进度），跑完自动收起成一行耗时；点头部可手动开合。 */
// memo：回合块/时间线行在输入框打字时 props 不变，直接跳过渲染（配合 Markdown 的 memo 消除打字卡顿）
const TurnBlock = memo(function TurnBlock({ agent, rows, final, live }: { agent: AgentView; rows: ChatItem[]; final?: ChatItem; live: boolean }) {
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
  const last = rows[rows.length - 1];
  const thinkingNow = live && last?.kind === 'thinking' && !last.thinkingDone;
  const thinkTail = thinkingNow ? clipTail(last!.text ?? '', 40) : '';
  // 老板拍板：回合展开时头部只显示「正在思考…」，实时尾巴只在时间线思考行显示；折叠时头部才带尾巴
  const head = !live && final
    ? `⏱ ${t('chat.duration', { d: dur })}`
    : thinkingNow
      ? (thinkTail && !open ? t('chat.thinkingTail', { tail: thinkTail }) : t('chat.thinking'))
      : t('chat.turnRunning');
  // 纯文字回答（没有思考/工具/待办）不套回合壳，直接显示回答
  const showHead = live || rows.length > 0;
  const disp = useMemo(() => displayRows(rows), [rows]);
  return (
    <div className="msg theirs turn">
      {showHead && (
        <button className="turn-head" onClick={() => rows.length > 0 && setManual(!open)}>
          {live && <LoadingOutlined className="turn-spin" />}
          <span className="turn-title">{head}</span>
          {rows.length > 0 && (open ? <DownOutlined className="turn-chev" /> : <RightOutlined className="turn-chev" />)}
        </button>
      )}
      {open && rows.length > 0 && (
        <div className="turn-body">
          {disp.map((d) => {
            if (d.kind === 'para') return <div key={d.it.id} className="tl-para"><Markdown text={d.it.text ?? ''} /></div>;
            if (d.kind === 'todo') return <TodoBlock key={d.it.id} item={d.it} />;
            if (d.kind === 'grp') return <ToolGroup key={`grp-${d.items[0]?.id}`} grp={d} live={live} />;
            return <TlRow key={d.it.id} item={d.it} live={live} />;
          })}
        </div>
      )}
      {final && <AgentMessage agent={agent} it={final} streaming={live && Boolean(final)} />}
    </div>
  );
});

/** 时间线里的一步（思考 / 工具调用）：摘要行 + › 箭头，点开看详细内容。
 *  思考：完成=「思考过程 ›」，执行中=「正在思考 <实时尾巴>」；工具：摘要 + 类型图标。 */
const TlRow = memo(function TlRow({ item, live }: { item: ChatItem; live: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const think = item.kind === 'thinking';
  const thinkLive = think && live && !item.thinkingDone;
  const running = !think && item.toolOk === undefined;
  const tail = think ? clipTail(item.text ?? '', 60) : '';
  const sum = think
    ? (thinkLive ? (tail ? t('chat.thinkingTail', { tail }) : t('chat.thinking')) : t('chat.thought'))
    : `${running ? `${t('chat.executing')} ` : ''}${item.toolSummary ?? item.toolName ?? ''}`.trim();
  return (
    <div className={`tl-row ${running || thinkLive ? 'running' : ''}`}>
      <button className="tl-row-head" onClick={() => setOpen((o) => !o)}>
        {think
          ? <BulbOutlined className="tl-think-icon" />
          : <ToolIcon name={item.toolName ?? ''} ok={item.toolOk} running={running} />}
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
});

/** 工具类型图标（Trae 式：搜索🔍/读取📄/命令💻…按类型给图标），失败显示红 ✕ */
function ToolIcon({ name, ok, running }: { name: string; ok?: boolean; running?: boolean }) {
  if (running) return <LoadingOutlined />;
  if (ok === false) return <span className="tl-dot fail">✕</span>;
  const icon = name === 'read_file' ? <FileTextOutlined />
    : name === 'list_dir' ? <SearchOutlined />
    : name === 'write_file' ? <EditOutlined />
    : name === 'run_command' ? <CodeOutlined />
    : name === 'web_fetch' || name.startsWith('browser_') ? <GlobalOutlined />
    : name === 'github_search' ? <GithubOutlined />
    : name === 'load_skill' ? <AppstoreAddOutlined />
    : name === 'send_message' ? <SendOutlined />
    : name.startsWith('mcp_') ? <ApiOutlined />
    : null;
  return icon ?? <span className="tl-dot ok">✓</span>;
}

/** 同类工具连着跑就合并成一行计数摘要（Trae 式「已读取 3 个文件 ›」），点开逐条看 */
function ToolGroup({ grp, live }: { grp: Extract<Disp, { kind: 'grp' }>; live: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const label = grp.key.startsWith('op:')
    ? t('chat.grpNamed', { n: grp.items.length, name: grp.items[0]?.toolName ?? grp.key.slice(3) })
    : t(`chat.grp.${grp.key}`, { n: grp.items.length });
  const anyRunning = live && grp.items.some((x) => x.toolOk === undefined);
  const failed = grp.items.some((x) => x.toolOk === false);
  return (
    <div className={`tl-row ${anyRunning ? 'running' : ''}`}>
      <button className="tl-row-head" onClick={() => setOpen((o) => !o)}>
        <ToolIcon name={grp.items[0]?.toolName ?? ''} ok={failed ? false : undefined} running={anyRunning} />
        <span className="tl-sum">{label}</span>
        {open ? <DownOutlined /> : <RightOutlined />}
      </button>
      {open && (
        <div className="tl-grp-detail">
          {grp.items.map((x, i) => <TlRow key={x.id} item={x} live={live && i === grp.items.length - 1} />)}
        </div>
      )}
    </div>
  );
}

/** todo_write 的待办行（Trae 式）：绿勾=完成、转圈=进行中、空心圈=待做，整份平铺在时间线里 */
function TodoBlock({ item }: { item: ChatItem }) {
  const rows = item.todos ?? [];
  if (!rows.length) return null;
  return (
    <div className="todo-block">
      {rows.map((td, i) => (
        <div key={i} className="todo-row">
          {td.status === 'completed'
            ? <CheckCircleFilled className="todo-ico done" />
            : td.status === 'in_progress'
              ? <LoadingOutlined className="todo-ico doing" />
              : <span className="todo-ico pend" />}
          <span className="todo-txt">{td.content}</span>
        </div>
      ))}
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
