// 插件页：两个来源——「已安装」（本地，可启停）与「市场」（服务器端索引，点安装才下载）。
// 布局：页签 + 搜索 + 卡片网格 + 列表⇄详情。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { App as AntApp, Button, Empty, Input, Progress, Spin, Switch, Tabs, Tag } from 'antd';
import { ArrowLeftOutlined, CloudDownloadOutlined, FolderOpenOutlined, ImportOutlined, ReloadOutlined, SearchOutlined, ThunderboltOutlined } from '@ant-design/icons';
import type { MarketEntry, PluginView, ToolRequirement, ToolStatusView } from '@shared/types';
import { api, errorText } from '../api';
import { getLocale, useT } from '../i18n';

type Kind = 'all' | 'workflow' | 'pipeline' | 'skills' | 'mcp';
type Source = 'installed' | 'market';

const kindColor = (k: string) => (k === 'pipeline' ? 'orange' : k === 'workflow' ? 'purple' : k === 'mcp' ? 'green' : 'blue');
const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const bi = (zh: string, en: string) => (getLocale() === 'zh-CN' ? zh : en);

/** 业务分类口径：与 docs/PLUGIN-ROADMAP.md 一致 */
const CATEGORY_ORDER = ['game', 'web', 'docs', 'data', 'media', 'auto', 'research', 'ops'];
const CATEGORY_META: Record<string, { zh: string; en: string }> = {
  game: { zh: '游戏', en: 'Games' },
  web: { zh: 'Web 开发', en: 'Web' },
  docs: { zh: '文档', en: 'Docs' },
  data: { zh: '数据', en: 'Data' },
  media: { zh: '内容创作', en: 'Media' },
  auto: { zh: '自动化', en: 'Automation' },
  research: { zh: '研究', en: 'Research' },
  ops: { zh: '协作', en: 'Ops' },
};
/** 业务分类的中文/英文名；没写 category 的老插件不显示 */
const catLabel = (c?: string) => {
  if (!c) return '';
  const m = CATEGORY_META[c];
  return m ? bi(m.zh, m.en) : c;
};
const catColor = (c?: string) =>
  ({ game: 'geekblue', web: 'blue', docs: 'cyan', data: 'gold', media: 'magenta', auto: 'orange', research: 'green', ops: 'lime' } as Record<string, string>)[c ?? ''] ?? 'default';

export function PluginsPanel() {
  const { message } = AntApp.useApp();
  const t = useT();
  const kindLabel = (k: string) => (k === 'pipeline' ? t('plugins.kindPipeline') : k === 'workflow' ? t('plugins.kindWorkflow') : k === 'mcp' ? t('plugins.kindMcp') : t('plugins.kindSkills'));
  const [source, setSource] = useState<Source>(() => (new URLSearchParams(location.hash.replace(/^#/, '')).get('tab') === 'market' ? 'market' : 'installed'));
  const [list, setList] = useState<PluginView[] | null>(null);
  const [market, setMarket] = useState<MarketEntry[] | null>(null);
  const [marketErr, setMarketErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  /** 业务分类筛选：'all' 或 game / web / docs… */
  const [cat, setCat] = useState<string>('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [installing, setInstalling] = useState<string | null>(null);
  const [toolBusy, setToolBusy] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(() => new URLSearchParams(location.hash.replace(/^#/, '')).get('plugin'));
  const [skillText, setSkillText] = useState<Record<string, string>>({});
  /** 插件依赖的工具（Blender 便携版等）状态 */
  const [tools, setTools] = useState<ToolStatusView[]>([]);

  const loadTools = useCallback(async () => {
    try {
      setTools(await api.call<ToolStatusView[]>('plugins.tools'));
    } catch {
      // 工具状态读不到不影响插件列表
    }
  }, []);

  const load = useCallback(async () => {
    try {
      setList(await api.call<PluginView[]>('plugins.list'));
    } catch (e) {
      message.error(errorText(e));
      setList([]);
    }
  }, [message]);

  const loadMarket = useCallback(async () => {
    try {
      setMarket(await api.call<MarketEntry[]>('plugins.market.list'));
      setMarketErr(null);
    } catch (e) {
      // 连不上就如实说原因，不假装"市场是空的"
      setMarket([]);
      setMarketErr(errorText(e));
    }
  }, []);

  useEffect(() => {
    void load();
    void loadTools();
  }, [load, loadTools]);

  // 后端推进度：下载中、装好、失败都靠这条事件刷新，不用轮询
  useEffect(
    () =>
      api.onEvent((evt) => {
        if (evt.type === 'tools-changed') setTools(evt.tools);
        else if (evt.type === 'plugins-changed') void load();
      }),
    [load],
  );

  useEffect(() => {
    if (source === 'market' && market === null) void loadMarket();
  }, [source, market, loadMarket]);

  const toggle = async (p: PluginView, enabled: boolean) => {
    setBusy(p.id);
    try {
      await api.call('plugins.set', p.id, enabled);
      await load();
      message.success(`${p.name} ${enabled ? t('plugins.enabled') : t('plugins.disabled')}`);
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const reload = async () => {
    try {
      setList(await api.call<PluginView[]>('plugins.reload'));
      if (source === 'market') await loadMarket();
      message.success(t('plugins.reload'));
    } catch (e) {
      message.error(errorText(e));
    }
  };

  /** 从本地文件夹安装（同 id 会覆盖旧版）：加插件不用重新打包发版 */
  const installFromFolder = async () => {
    const dir = await api.pickFolder();
    if (!dir) return;
    setBusy('__install');
    try {
      const p = await api.call<PluginView>('plugins.install', dir);
      await load();
      message.success(`${p.name} v${p.version} ${t('plugins.installedTag')}`);
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  /** 打开用户插件目录：把插件文件夹直接丢进去也生效（重启后加载） */
  const openFolder = async () => {
    try {
      const r = await api.call<{ dir: string }>('plugins.dir');
      await api.openPath(r.dir);
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const install = async (m: MarketEntry) => {
    setInstalling(m.id);
    try {
      await api.call('plugins.market.install', m.id);
      await load();
      await loadMarket();
      message.success(`${m.name} v${m.version} ${t('plugins.installedTag')}`);
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setInstalling(null);
    }
  };

  /** 手动装依赖工具：装插件后会自动开始，这里用于失败重试 / 可选依赖 */
  const installTool = async (id: string) => {
    setToolBusy(id);
    try {
      await api.call<ToolStatusView>('plugins.tool.install', id);
      await loadTools();
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setToolBusy(null);
    }
  };

  const openSkill = async (p: PluginView, name: string) => {    const key = `${p.id}:${name}`;
    if (skillText[key]) {
      setSkillText((m) => {
        const n = { ...m };
        delete n[key];
        return n;
      });
      return;
    }
    try {
      const r = await api.call<{ name: string; content: string }>('plugins.skill', p.id, name);
      setSkillText((m) => ({ ...m, [key]: r.content }));
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const matches = (haystack: string) => !q.trim() || haystack.toLowerCase().includes(q.trim().toLowerCase());

  const shownLocal = useMemo(() => {
    return (list ?? []).filter((p) => {
      if (kind !== 'all' && p.kind !== kind) return false;
      if (cat !== 'all' && (p.category ?? '') !== cat) return false;
      return matches(`${p.name} ${p.id} ${p.description} ${catLabel(p.category)} ${(p.stages ?? []).join(' ')} ${p.skillSummaries.map((s) => s.name).join(' ')}`);
    });
  }, [list, q, kind, cat]);

  const shownMarket = useMemo(() => {
    return (market ?? []).filter((p) => {
      if (kind !== 'all' && p.kind !== kind) return false;
      if (cat !== 'all' && (p.category ?? '') !== cat) return false;
      return matches(`${p.name} ${p.id} ${p.description} ${catLabel(p.category)} ${(p.stages ?? []).join(' ')}`);
    });
  }, [market, q, kind, cat]);

  const current = (list ?? []).find((p) => p.id === openId) ?? null;
  const activePipeline = (list ?? []).find((p) => p.enabled && p.kind === 'pipeline');
  const count = (arr: Array<{ kind: string }> | null, k: Kind) => (arr ?? []).filter((p) => k === 'all' || p.kind === k).length;

  /** 依赖工具状态文案 */
  const depState = (st?: ToolStatusView) =>
    !st || st.state === 'missing' ? t('plugins.depMissing') : st.state === 'ready' ? t('plugins.depReady') : st.state === 'installing' ? t('plugins.depInstalling') : t('plugins.depFailed');

  /** 卡片上的依赖条（只看状态，真正安装按钮在详情页，避免卡片嵌套按钮） */
  const depChips = (reqs: ToolRequirement[]) =>
    reqs.length === 0 ? null : (
      <div className="plugin-block">
        <div className="plugin-block-title">{t('plugins.deps')}（{reqs.length}）</div>
        <div className="plugin-chips">
          {reqs.map((r) => (
            <span className="plugin-chip" key={r.id}>
              {r.name || r.id}{r.version ? ` ${r.version}` : ''} · {depState(tools.find((x) => x.id === r.id))}
              {!r.url ? `（${t('plugins.depManual')}）` : ''}
              {r.optional ? `（${t('plugins.depOptional')}）` : ''}
            </span>
          ))}
        </div>
      </div>
    );

  // 业务分类：当前来源里有哪几类、各多少个（跟随上面的形态筛选）
  const sourceList = source === 'installed' ? list : market;
  const catCounts = useMemo(() => {
    const m = new Map<string, number>();
    let total = 0;
    for (const p of sourceList ?? []) {
      if (kind !== 'all' && p.kind !== kind) continue;
      total += 1;
      if (p.category) m.set(p.category, (m.get(p.category) ?? 0) + 1);
    }
    m.set('__total', total);
    return m;
  }, [sourceList, kind]);
  const cats = useMemo(
    () =>
      [...catCounts.keys()]
        .filter((c) => c !== '__total')
        .sort((a, b) => {
          const ia = CATEGORY_ORDER.indexOf(a);
          const ib = CATEGORY_ORDER.indexOf(b);
          return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
        }),
    [catCounts],
  );
  /** 当前形态下的插件总数（业务分类"全部"上的数字） */
  const totalShown = catCounts.get('__total') ?? 0;

  return (
    <section className="main plugins-page">
      <div className="chat-head">
        {current ? (
          <button className="crumb-back" onClick={() => setOpenId(null)}>
            <ArrowLeftOutlined /> {t('plugins.title')}
          </button>
        ) : (
          <span className="name">{t('plugins.title')}</span>
        )}
        {current && <span className="sub">/ {current.name}</span>}
        <div className="right">
          <Button size="small" icon={<ReloadOutlined />} onClick={() => void reload()}>{t('plugins.reload')}</Button>
        </div>
      </div>

      <div className="chat-scroll">
        {current ? (
          <PluginDetail
            plugin={current}
            busy={busy === current.id}
            onToggle={(v) => void toggle(current, v)}
            skillText={skillText}
            onSkill={(n) => void openSkill(current, n)}
            tools={tools}
            toolBusy={toolBusy}
            onInstallTool={(id) => void installTool(id)}
          />
        ) : (
          <div className="plugins-wrap">
            <p className="plugins-sub">{t('plugins.subtitle')}</p>
            <p className="plugins-sub" style={{ opacity: 0.85 }}>{t('plugins.scopeHint')}</p>

            <Tabs
              size="small"
              activeKey={source}
              onChange={(k) => { setSource(k as Source); setQ(''); setKind('all'); setCat('all'); }}
              items={[
                { key: 'installed', label: `${t('plugins.sourceInstalled')}（${(list ?? []).length}）` },
                { key: 'market', label: `${t('plugins.sourceMarket')}${market && !marketErr ? `（${market.length}）` : ''}` },
              ]}
            />

            <div className="plugins-toolbar">
              <Tabs
                size="small"
                type="card"
                activeKey={kind}
                onChange={(k) => {
                  setKind(k as Kind);
                  // 换形态后当前业务没剩东西就退回"全部业务"，避免看到空列表不知为何
                  if (cat !== 'all' && !(sourceList ?? []).some((p) => p.kind === k && p.category === cat)) setCat('all');
                }}
                items={[
                  { key: 'all', label: `${t('plugins.all')} ${count(source === 'installed' ? list : market, 'all')}` },
                  { key: 'workflow', label: `${t('plugins.kindWorkflow')} ${count(source === 'installed' ? list : market, 'workflow')}` },
                  { key: 'skills', label: `${t('plugins.kindSkills')} ${count(source === 'installed' ? list : market, 'skills')}` },
                  { key: 'mcp', label: `${t('plugins.kindMcp')} ${count(source === 'installed' ? list : market, 'mcp')}` },
                ]}
              />
              <Input
                allowClear
                size="small"
                prefix={<SearchOutlined />}
                placeholder={t('plugins.search')}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                style={{ width: 200 }}
              />
              <Button size="small" icon={<FolderOpenOutlined />} onClick={() => void openFolder()} title={t('plugins.openFolderHint')}>
                {t('plugins.openFolder')}
              </Button>
              <Button size="small" type="primary" ghost icon={<ImportOutlined />} loading={busy === '__install'} onClick={() => void installFromFolder()}>
                {t('plugins.installFolder')}
              </Button>
            </div>

            {/* 业务分类：市场里按用途分开，不跟"技能包/MCP"这种形态混在一起 */}
            <div className="plugins-cats">
              <button className={`plugins-cat ${cat === 'all' ? 'on' : ''}`} onClick={() => setCat('all')}>
                {bi('全部业务', 'All areas')} <span>{totalShown}</span>
              </button>
              {cats.map((c) => (
                <button key={c} className={`plugins-cat ${cat === c ? 'on' : ''}`} onClick={() => setCat(c)}>
                  {catLabel(c)} <span>{catCounts.get(c) ?? 0}</span>
                </button>
              ))}
            </div>

            {source === 'installed' && activePipeline && (
              <div className="plugins-active"><ThunderboltOutlined /> {t('plugins.activePipeline')}：{activePipeline.name}</div>
            )}

            {source === 'installed' ? (
              list === null ? (
                <div className="plugins-loading"><Spin /></div>
              ) : shownLocal.length === 0 ? (
                <Empty description={t('plugins.empty')} image={Empty.PRESENTED_IMAGE_SIMPLE} />
              ) : (
                <div className="plugins-grid">
                  {shownLocal.map((p) => (
                    <button className={`plugin-card ${p.enabled ? 'on' : ''}`} key={`${p.source}:${p.id}`} onClick={() => setOpenId(p.id)}>
                      <div className="plugin-top">
                        <span className="plugin-icon" style={{ background: p.color || '#8b6cf6' }}>{(p.name || '?').slice(0, 1)}</span>
                        <div className="plugin-id">
                          <div className="plugin-name">{p.name}</div>
                          <div className="plugin-meta">v{p.version} · {p.author || 'Bot Studio'} · {p.source === 'user' ? t('plugins.user') : t('plugins.builtin')}</div>
                        </div>
                        <span className="plugin-switch" onClick={(e) => e.stopPropagation()}>
                          <Switch size="small" checked={p.enabled} loading={busy === p.id} onChange={(v) => void toggle(p, v)} />
                        </span>
                      </div>
                      <div className="plugin-tags">
                        {catLabel(p.category) && <Tag color={catColor(p.category)} bordered={false}>{catLabel(p.category)}</Tag>}
                        <Tag color={kindColor(p.kind)} bordered={false}>
                          {kindLabel(p.kind)}
                        </Tag>
                        {p.enabled && <Tag color="green" bordered={false}>{t('plugins.enabled')}</Tag>}
                      </div>
                      <p className="plugin-desc">{p.description}</p>
                      {(p.stages ?? []).length > 0 && (
                        <div className="plugin-block">
                          <div className="plugin-block-title">{t('plugins.stages')}（{p.stages!.length}）</div>
                          <div className="plugin-chips">
                            {p.stages!.slice(0, 6).map((s, i) => <span className="plugin-chip" key={i}>{i + 1}. {s}</span>)}
                            {p.stages!.length > 6 && <span className="plugin-chip">+{p.stages!.length - 6}</span>}
                          </div>
                        </div>
                      )}
                      {(p.skillSummaries ?? []).length > 0 && (
                        <div className="plugin-block">
                          <div className="plugin-block-title">{t('plugins.skills')}（{p.skillSummaries.length}）</div>
                          <div className="plugin-skill-line">{p.skillSummaries.map((s) => s.name).join(' · ')}</div>
                        </div>
                      )}
                      {depChips(p.requires ?? [])}
                    </button>
                  ))}
                </div>
              )
            ) : marketErr ? (
              <div className="market-error">
                <div className="market-error-title">{marketErr}</div>
                <Button size="small" onClick={() => void loadMarket()}>{t('plugins.retry')}</Button>
              </div>
            ) : market === null ? (
              <div className="plugins-loading"><Spin /></div>
            ) : shownMarket.length === 0 ? (
              <Empty description={t('plugins.marketEmpty')} image={Empty.PRESENTED_IMAGE_SIMPLE} />
            ) : (
              <div className="plugins-grid">
                {shownMarket.map((m) => (
                  <article className={`plugin-card ${m.installed ? 'on' : ''}`} key={m.id}>
                    <div className="plugin-top">
                      <span className="plugin-icon" style={{ background: m.color || '#8b6cf6' }}>{(m.name || '?').slice(0, 1)}</span>
                      <div className="plugin-id">
                        <div className="plugin-name">{m.name}</div>
                        <div className="plugin-meta">v{m.version} · {m.author || 'Bot Studio'} · {kb(m.size)}</div>
                      </div>
                    </div>
                    <div className="plugin-tags">
                      {catLabel(m.category) && <Tag color={catColor(m.category)} bordered={false}>{catLabel(m.category)}</Tag>}
                      <Tag color={kindColor(m.kind)} bordered={false}>
                        {kindLabel(m.kind)}
                      </Tag>
                      {m.installed && <Tag color="green" bordered={false}>{t('plugins.installedTag')} v{m.installedVersion}</Tag>}
                    </div>
                    <p className="plugin-desc">{m.description}</p>
                    {(m.stages ?? []).length > 0 && (
                      <div className="plugin-block">
                        <div className="plugin-block-title">{t('plugins.stages')}（{m.stages!.length}）</div>
                        <div className="plugin-chips">
                          {m.stages!.slice(0, 6).map((s, i) => <span className="plugin-chip" key={i}>{i + 1}. {s}</span>)}
                          {m.stages!.length > 6 && <span className="plugin-chip">+{m.stages!.length - 6}</span>}
                        </div>
                      </div>
                    )}
                    {depChips(m.requires ?? [])}
                    <div className="plugin-market-foot">
                      <Button
                        type={m.updateAvailable ? 'primary' : 'default'}
                        size="small"
                        icon={<CloudDownloadOutlined />}
                        loading={installing === m.id}
                        disabled={m.installed && !m.updateAvailable}
                        onClick={() => void install(m)}
                      >
                        {installing === m.id ? t('plugins.installing') : m.updateAvailable ? t('plugins.update') : m.installed ? t('plugins.installedTag') : t('plugins.install')}
                      </Button>
                    </div>
                  </article>
                ))}
              </div>
            )}

            <p className="plugins-hint">{source === 'market' ? t('plugins.marketHint') : t('plugins.hint')}</p>
          </div>
        )}
      </div>
    </section>
  );
}

function PluginDetail(props: {
  plugin: PluginView;
  busy: boolean;
  onToggle: (v: boolean) => void;
  skillText: Record<string, string>;
  onSkill: (name: string) => void;
  tools: ToolStatusView[];
  toolBusy: string | null;
  onInstallTool: (id: string) => void;
}) {
  const t = useT();
  const p = props.plugin;
  const kindLabel = (k: string) => (k === 'pipeline' ? t('plugins.kindPipeline') : k === 'workflow' ? t('plugins.kindWorkflow') : k === 'mcp' ? t('plugins.kindMcp') : t('plugins.kindSkills'));
  return (
    <div className="plugins-wrap detail">
      <header className="plugin-hero">
        <span className="plugin-icon big" style={{ background: p.color || '#8b6cf6' }}>{(p.name || '?').slice(0, 1)}</span>
        <div className="plugin-hero-id">
          <h2>{p.name}</h2>
          <div className="plugin-meta">
            v{p.version} · {p.author || 'Bot Studio'} · {p.source === 'user' ? t('plugins.user') : t('plugins.builtin')} · {p.id}
          </div>
          <div className="plugin-tags">
            {catLabel(p.category) && <Tag color={catColor(p.category)} bordered={false}>{catLabel(p.category)}</Tag>}
            <Tag color={kindColor(p.kind)} bordered={false}>
              {kindLabel(p.kind)}
            </Tag>
            {p.enabled ? <Tag color="green" bordered={false}>{t('plugins.enabled')}</Tag> : <Tag bordered={false}>{t('plugins.disabled')}</Tag>}
          </div>
        </div>
        <div className="plugin-hero-action">
          <Switch checked={p.enabled} loading={props.busy} onChange={props.onToggle} />
        </div>
      </header>

      <p className="plugin-detail-desc">{p.description}</p>

      {(p.stages ?? []).length > 0 && (
        <section className="plugin-section">
          <h3>{t('plugins.stages')}（{p.stages!.length}）</h3>
          <ol className="plugin-steps">
            {p.stages!.map((s, i) => <li key={i}><span className="n">{i + 1}</span>{s}</li>)}
          </ol>
        </section>
      )}

      {(p.requires ?? []).length > 0 && (
        <section className="plugin-section">
          <h3>{t('plugins.deps')}（{p.requires!.length}）</h3>
          <p className="plugins-sub" style={{ marginTop: 0 }}>{t('plugins.depAutoHint')}</p>
          {p.requires!.map((r) => {
            const st = props.tools.find((x) => x.id === r.id);
            const state = st?.state ?? 'missing';
            const pct = state === 'installing' && st?.total ? Math.round(((st.received ?? 0) / st.total) * 100) : 0;
            return (
              <div className="plugin-skill" key={r.id}>
                <div className="plugin-skill-row">
                  <span className="plugin-skill-name">
                    {r.name || r.id}{r.version ? ` ${r.version}` : ''}
                  </span>
                  <span className="plugin-skill-desc">
                    {state === 'ready'
                      ? `${t('plugins.depReady')}${st?.exe ? ` · ${st.exe}` : ''}`
                      : state === 'installing'
                        ? `${t('plugins.depInstalling')}${st?.total ? ` ${Math.round((st.received ?? 0) / 1024 / 1024)}/${Math.round(st.total / 1024 / 1024)} MB` : ''}`
                        : state === 'failed'
                          ? `${t('plugins.depFailed')}：${st?.error ?? ''}`
                          : r.note || t('plugins.depMissing')}
                  </span>
                  {state !== 'ready' && state !== 'installing' && Boolean(r.url) && (
                    <Button size="small" loading={props.toolBusy === r.id} onClick={() => props.onInstallTool(r.id)}>
                      {state === 'failed' ? t('plugins.depRetry') : t('plugins.depInstall')}
                    </Button>
                  )}
                  {r.optional && <Tag bordered={false}>{t('plugins.depOptional')}</Tag>}
                </div>
                {state === 'installing' && <Progress percent={pct} size="small" status="active" />}
              </div>
            );
          })}
        </section>
      )}

      {(p.skillSummaries ?? []).length > 0 && (
        <section className="plugin-section">
          <h3>{t('plugins.skills')}（{p.skillSummaries.length}）</h3>
          {p.skillSummaries.map((s) => {
            const key = `${p.id}:${s.name}`;
            const text = props.skillText[key];
            return (
              <div className="plugin-skill" key={s.name}>
                <div className="plugin-skill-row">
                  <span className="plugin-skill-name">{s.name}</span>
                  <span className="plugin-skill-desc">{s.description}</span>
                  <Button type="link" size="small" onClick={() => props.onSkill(s.name)}>
                    {text ? t('plugins.collapse') : t('plugins.viewSkill')}
                  </Button>
                </div>
                {text && <pre className="skill-pre">{text}</pre>}
              </div>
            );
          })}
        </section>
      )}

      <section className="plugin-section">
        <h3>{t('plugins.path')}</h3>
        <code className="plugin-path">{p.path}</code>
      </section>
    </div>
  );
}