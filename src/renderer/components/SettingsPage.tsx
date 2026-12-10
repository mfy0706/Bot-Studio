// 设置（整页）：左侧导航 + 右侧内容。
// 服务商：国内几家 + 国外各家 CLI（Claude / ChatGPT / OpenCode / Gemini / Cursor / Grok …），
// 装没装、登没登都按本机探测结果如实显示；没有可靠安装命令的只提示去官网，不瞎跑。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { App as AntApp, AutoComplete, Button, Descriptions, Input, InputNumber, Modal, Select, Switch, Tag } from 'antd';
import {
  ApiOutlined, AppstoreOutlined, ArrowLeftOutlined, CheckCircleFilled, ClockCircleOutlined, CloudDownloadOutlined,
  InfoCircleOutlined, RobotOutlined, SettingOutlined, TeamOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import type { AcpAgent, AgentView, CustomAssistant, DirectProfile, LocalModelServer, ProviderId, ProviderStatus, Settings } from '@shared/types';
import { PROVIDER_LABELS } from '@shared/labels';
import { PROVIDERS, providerMeta } from '@shared/providers';
import { APP_VERSION } from '../version';
import { api, errorText } from '../api';
import { getLocale, setLocale, useT } from '../i18n';

export type SettingsTab = 'general' | 'providers' | 'assistant' | 'appearance' | 'notifications' | 'about' | 'pending';
type Tab = SettingsTab;

/** 标志色板 */
const LOGO_COLORS: Array<{ label: string; value: string }> = [
  { label: '薰衣草紫', value: '#8b6cf6' },
  { label: '绿色', value: '#4ade80' },
  { label: '金色', value: '#f0c14b' },
  { label: '陶土色', value: '#e07a5f' },
  { label: '蓝色', value: '#60a5fa' },
  { label: '玫瑰色', value: '#f472b6' },
  { label: '粉色', value: '#f9a8d4' },
  { label: '米色', value: '#e7d8c9' },
  { label: '灰色', value: '#9ca3af' },
  { label: '白色', value: '#ffffff' },
];

/** 还没做的设置子页：列出来但明确标"未实现"，不放假界面 */
const PENDING: Array<{ label: string; desc: string }> = [
  { label: '语音', desc: '语音输入/朗读、声音模型' },
  { label: '键盘快捷键', desc: '发送快捷键、命令面板' },
  { label: '保险库', desc: '密钥与凭据的统一存放' },
  { label: '浏览器配置文件', desc: '给助手用的独立浏览器环境' },
  { label: '站点', desc: '内置浏览器里保存的站点' },
  { label: '存储', desc: '磁盘占用与清理' },
  { label: '远程桌面', desc: '手机/其他电脑接管这台机器' },
  { label: '导入', desc: '从别的工具导入助手与对话' },
  { label: '迁移', desc: '换机迁移数据' },
  { label: '实验性', desc: '未定型的开关' },
  { label: '成员邀请', desc: '把助手分享给同事' },
];

/** 全部服务商（国内在前，国外在后；顺序在 shared/providers.ts 里定义） */
const ALL_PROVIDERS: ProviderId[] = PROVIDERS.map((p) => p.id);

interface Props {
  settings: Settings | null;
  agents: AgentView[];
  onSaved: () => void;
  onBack: () => void;
  onOpenSchedule: () => void;
  /** 从外部指定打开哪个子页（例如点左栏「驱动与模型」直接到服务商）；不给就用 hash 里的 */
  initialTab?: Tab | null;
}

export function SettingsPage({ settings, agents, onSaved, onBack, onOpenSchedule, initialTab }: Props) {
  const t = useT();
  const [tab, setTab] = useState<Tab>(() => {
    const want = new URLSearchParams(location.hash.replace(/^#/, '')).get('settings');
    const valid: Tab[] = ['general', 'appearance', 'providers', 'notifications', 'assistant', 'about', 'pending'];
    return valid.includes(want as Tab) ? (want as Tab) : 'providers';
  });
  const [q, setQ] = useState('');
  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  const nav: Array<{ key: Tab; label: string; icon: React.ReactNode; group?: string }> = [
    { key: 'general', label: t('settings.tabGeneral'), icon: <SettingOutlined /> },
    { key: 'appearance', label: t('settings.tabAppearance'), icon: <AppstoreOutlined /> },
    { key: 'providers', label: t('settings.tabProviders'), icon: <ApiOutlined /> },
    { key: 'notifications', label: t('settings.tabNotifications'), icon: <ThunderboltOutlined /> },
    { key: 'assistant', label: t('settings.groupAssistant'), icon: <RobotOutlined />, group: t('settings.groupAssistant') },
    { key: 'about', label: t('settings.tabAbout'), icon: <InfoCircleOutlined /> },
  ];

  const shown = nav.filter((n) => !q.trim() || n.label.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <section className="main settings-page">
      <div className="chat-head">
        <button className="crumb-back" onClick={onBack}><ArrowLeftOutlined /> {t('settings.title')}</button>
        <div className="right">
          <Input
            size="small"
            allowClear
            placeholder={t('settings.search')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ width: 200 }}
          />
        </div>
      </div>

      <div className="settings-body">
        <nav className="settings-nav">
          <div className="settings-nav-head">{t('settings.local')}</div>
          {shown.map((n) => (
            <div key={n.key}>
              {n.group && <div className="settings-nav-group">{n.group}</div>}
              <button className={`settings-nav-item ${tab === n.key ? 'on' : ''}`} onClick={() => setTab(n.key)}>
                {n.icon}<span>{n.label}</span>
              </button>
            </div>
          ))}
          <div className="settings-nav-group">{t('settings.pendingGroup')}</div>
          <button className={`settings-nav-item ${tab === 'pending' ? 'on' : ''}`} onClick={() => setTab('pending')}>
            <InfoCircleOutlined /><span>{t('settings.pending')}</span>
          </button>
        </nav>

        <div className="settings-content">
          {tab === 'providers' && <ProvidersTab settings={settings} onSaved={onSaved} />}
          {tab === 'appearance' && <AppearanceTab settings={settings} onSaved={onSaved} />}
          {tab === 'notifications' && <NotificationsTab settings={settings} onSaved={onSaved} />}
          {tab === 'general' && <GeneralTab settings={settings} onSaved={onSaved} />}
          {tab === 'assistant' && <AssistantTab agents={agents} settings={settings} onSaved={onSaved} onOpenSchedule={onOpenSchedule} />}
          {tab === 'about' && <AboutTab />}
          {tab === 'pending' && (
            <div className="settings-pane">
              <h2>{t('settings.pending')}</h2>
              <p className="field-hint" style={{ marginBottom: 14 }}>{t('settings.pendingNote')}</p>
              {PENDING.map((p) => (
                <div key={p.label} className="settings-row">
                  <div>
                    <div className="settings-row-title">{p.label}</div>
                    <div className="settings-row-desc">{p.desc}</div>
                  </div>
                  <Tag>{t('settings.notYet')}</Tag>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

// ===== 服务商 =====
function ProvidersTab({ settings, onSaved }: { settings: Settings | null; onSaved: () => void }) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [catalog, setCatalog] = useState<ProviderStatus[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<ProviderId | null>(null);
  const [q, setQ] = useState('');

  const load = useCallback(async (force = false) => {
    setBusy(true);
    try {
      const rows = await api.call<ProviderStatus[]>('providers.catalog', [force]);
      setCatalog(rows);
    } catch (e) {
      message.error(errorText(e));
      setCatalog([]);
    } finally {
      setBusy(false);
    }
  }, [message]);

  useEffect(() => {
    void load();
  }, [load]);

  const mine = useMemo(() => {
    // 探测没回来之前也先全部列出来（状态显示"探测中"），避免空白
    const rows: ProviderStatus[] = ALL_PROVIDERS.map((id) => {
      const hit = (catalog ?? []).find((c) => c.id === id);
      if (hit) return hit;
      return {
        id,
        installed: false,
        version: undefined,
        reason: t('settings.probing'),
        login: 'unknown',
        loginDetail: t('settings.probing'),
        models: [],
        modelsReason: t('settings.probing'),
      } as ProviderStatus;
    });
    const norm = q.trim().toLowerCase();
    const filtered = norm
      ? rows.filter((r) => {
          const m = providerMeta(r.id);
          return `${m?.name ?? ''} ${m?.cliName ?? ''} ${r.id}`.toLowerCase().includes(norm);
        })
      : rows;
    return {
      connected: filtered.filter((c) => c.installed),
      others: filtered.filter((c) => !c.installed),
    };
  }, [catalog, t, q]);

  /** 改了接口/本地模型后顺带把这一页的探测结果刷新一遍，免得状态还停在"检查中" */
  const saveAndRefresh = useCallback(() => {
    onSaved();
    void load(true);
  }, [onSaved, load]);

  const setDefault = async (id: ProviderId) => {
    try {
      await api.call('settings.set', { defaultProvider: id });
      onSaved();
      message.success(t('settings.saved'));
    } catch (e) {
      message.error(errorText(e));
    }
  };

  return (
    <div className="settings-pane">
      <h2>{t('settings.tabProviders')}</h2>

      <div className="settings-row">
        <div>
          <div className="settings-row-title">{t('settings.defaultProvider')}</div>
          <div className="settings-row-desc">{t('settings.defaultProviderDesc')}</div>
        </div>
        <Select
          size="small"
          style={{ width: 260 }}
          value={settings?.defaultProvider ?? 'direct'}
          onChange={(v) => void setDefault(v as ProviderId)}
          options={PROVIDERS.filter((p) => p.runImplemented).map((p) => ({ value: p.id, label: p.name }))}
        />
      </div>

      <div className="settings-section">
        <div className="settings-section-head">
          <span>{t('settings.connected')}</span>
          <div className="provider-tools">
            <Input.Search size="small" allowClear placeholder={t('settings.searchProvider')} value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 200 }} />
            <Button size="small" loading={busy} onClick={() => void load(true)}>{t('settings.probe')}</Button>
          </div>
        </div>
        {mine.connected.length === 0 ? (
          <div className="muted" style={{ padding: '8px 0' }}>{t('settings.noneConnected')}</div>
        ) : mine.connected.map((s) => (
          <ProviderRow key={s.id} status={s} open={open === s.id} onToggle={() => setOpen(open === s.id ? null : s.id)} settings={settings} onSaved={saveAndRefresh} />
        ))}
      </div>

      <div className="settings-section">
        <div className="settings-section-head"><span>{t('settings.otherProviders')}</span><span className="muted" style={{ fontSize: 12 }}>{mine.others.length}</span></div>
        {mine.others.length === 0 ? (
          <div className="muted" style={{ padding: '8px 0' }}>{q ? t('settings.noMatch') : t('settings.allInstalled')}</div>
        ) : mine.others.map((s) => (
          <ProviderRow key={s.id} status={s} open={open === s.id} onToggle={() => setOpen(open === s.id ? null : s.id)} settings={settings} onSaved={saveAndRefresh} />
        ))}
      </div>

      <p className="field-hint">{t('settings.providerNote')}</p>

      <Extras settings={settings} onSaved={onSaved} />
      <CustomSection settings={settings} onSaved={onSaved} />
    </div>
  );
}

/** 本机模型服务（Ollama / LM Studio）：没有密钥；选模型 → 测试 → 保存为接口 */
function LocalModelConfig({ settings, onSaved }: { settings: Settings | null; onSaved: () => void }) {
  const { message } = AntApp.useApp();
  const [servers, setServers] = useState<LocalModelServer[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState('http://127.0.0.1:11434/v1');
  const [model, setModel] = useState('');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  const scan = useCallback(async () => {
    setBusy(true);
    try {
      const rows = await api.call<LocalModelServer[]>('localModels.detect');
      setServers(rows);
      const first = rows.find((r) => r.reachable && r.models.length > 0);
      if (first) {
        setUrl((cur) => (rows.some((r) => r.reachable && r.models.length > 0 && r.url === cur) ? cur : first.url));
        setModel((cur) => (cur && first.models.includes(cur) ? cur : first.models[0]!));
      }
    } catch (e) {
      message.error(errorText(e));
      setServers([]);
    } finally {
      setBusy(false);
    }
  }, [message]);

  // 打开设置页就顺手扫一次，省得老板再点
  useEffect(() => {
    void scan();
  }, [scan]);

  const trim = (u: string) => u.replace(/\/+$/, '');
  const current = (servers ?? []).find((r) => trim(r.url) === trim(url));
  const models = current?.models ?? [];
  const saved = (settings?.directProfiles ?? []).find((p) => trim(p.baseUrl) === trim(url));

  const test = async () => {
    if (!model) return message.warning('先选一个模型');
    setTesting(true);
    try {
      const r = await api.call<{ ok: boolean; error?: string; latencyMs?: number }>('providers.testModel', { baseUrl: url.trim(), apiKey: '', model });
      if (r.ok) message.success(`这个模型能用${r.latencyMs ? `（${r.latencyMs} ms）` : ''}`);
      else message.error(r.error ?? '没测通');
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (!model) return message.warning('先选一个模型');
    setSaving(true);
    try {
      const name = url.includes('11434') ? 'Ollama（本机）' : url.includes('1234') ? 'LM Studio（本机）' : `本地模型（${url}）`;
      const list = await api.call<DirectProfile[]>('profiles.save', { id: saved?.id, name, baseUrl: url.trim(), apiKey: '', model });
      const hit = (list ?? []).find((p) => p.id === saved?.id) ?? (list ?? []).find((p) => trim(p.baseUrl) === trim(url));
      if (hit) await api.call('profiles.activate', hit.id);
      await api.call('settings.set', { defaultProvider: 'local', defaultModel: model });
      onSaved();
      message.success('已存成接口，并切成当前接口');
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ marginTop: 10 }}>
      <p className="field-hint" style={{ marginTop: 0 }}>模型服务在这台电脑或同一局域网的另一台都行：地址填 {'http://机器地址:11434/v1'}，选一个模型点「测试」，能回话就点「保存为接口」；之后建助手时「服务商」里选「本地模型」就能用。</p>
      <div className="create-model">
        <Input value={url} onChange={(e) => setUrl(e.target.value)} style={{ width: 280 }} placeholder="http://127.0.0.1:11434/v1" />
        <Button size="small" loading={busy} onClick={() => void scan()}>重新扫描</Button>
      </div>
      <div className="create-model" style={{ marginTop: 8 }}>
        <Select
          size="small"
          value={model || undefined}
          onChange={(v) => setModel(v)}
          options={models.map((m) => ({ value: m, label: m }))}
          style={{ minWidth: 240 }}
          placeholder={busy ? '扫描中…' : models.length ? '选一个模型' : '这个地址没扫到模型'}
        />
        <Button size="small" loading={testing} disabled={!model} onClick={() => void test()}>测试</Button>
        <Button size="small" type="primary" loading={saving} disabled={!model} onClick={() => void save()}>保存为接口</Button>
      </div>
      {(servers ?? []).length > 0 && (
        <div className="field-hint" style={{ marginTop: 6 }}>
          {(servers ?? []).filter((r) => r.reachable).length === 0
            ? '没连上任何模型服务：确认 Ollama / LM Studio 开着，地址一般以 /v1 结尾（局域网也行，例如 http://192.168.1.9:11434/v1）。'
            : (servers ?? []).filter((r) => r.reachable).map((r) => `${r.kind === 'ollama' ? 'Ollama' : r.kind === 'lmstudio' ? 'LM Studio' : r.url}：${r.models.length} 个模型`).join('　·　')}
        </div>
      )}
    </div>
  );
}

/** ACP 注册表 + 自定义助手 */
function CustomSection({ settings, onSaved }: { settings: Settings | null; onSaved: () => void }) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [agents, setAgents] = useState<AcpAgent[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState('');
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [kind, setKind] = useState<'cli' | 'acp'>('cli');
  const [trial, setTrial] = useState<CustomAssistant | null>(null);
  const [trialPrompt, setTrialPrompt] = useState('');
  const [trialOut, setTrialOut] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const list = settings?.customAssistants ?? [];

  const save = async (patch: Record<string, unknown>) => {
    try {
      await api.call('settings.set', patch);
      onSaved();
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const loadRegistry = async () => {
    setLoading(true);
    try {
      setAgents(await api.call<AcpAgent[]>('acpRegistry.list'));
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setLoading(false);
    }
  };

  const add = (n: string, cmd: string, k: 'cli' | 'acp') => {
    const item: CustomAssistant = { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, name: n.slice(0, 60), command: cmd.slice(0, 2000), kind: k };
    void save({ customAssistants: [...list, item] });
    message.success(t('custom.added'));
  };

  const run = async () => {
    if (!trial) return;
    setRunning(true);
    setTrialOut(null);
    try {
      const r = await api.call<{ ok: boolean; stdout: string; stderr: string; code: number | null }>('customAssistants.run', [trial.id, trialPrompt]);
      setTrialOut(`${r.ok ? '✓' : `✗ (exit ${String(r.code)})`}\n${r.stdout || ''}${r.stderr ? `\n--- stderr ---\n${r.stderr}` : ''}`);
    } catch (e) {
      setTrialOut(`✗ ${errorText(e)}`);
    } finally {
      setRunning(false);
    }
  };

  const matched = (agents ?? []).filter((a) => !q.trim() || `${a.name} ${a.id}`.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <>
      <div className="settings-section">
        <div className="settings-section-head">
          <span>{t('custom.registry')}</span>
          <div className="provider-tools">
            <Input size="small" allowClear placeholder={t('custom.searchRegistry')} value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 180 }} />
            <Button size="small" loading={loading} onClick={() => void loadRegistry()}>{t('custom.loadRegistry')}</Button>
          </div>
        </div>
        <p className="field-hint">{t('custom.registryHint')}</p>
        {agents && (
          <div className="acp-list">
            {matched.slice(0, 60).map((a) => (
              <div key={a.id} className="acp-row">
                <div className="acp-main">
                  <div className="acp-name">{a.name} <span className="muted">v{a.version}</span></div>
                  <div className="acp-desc">{a.description}</div>
                  <div className="acp-cmd">{a.command}</div>
                </div>
                <Button size="small" onClick={() => add(a.name, a.command, 'acp')}>{t('custom.add')}</Button>
              </div>
            ))}
            {matched.length === 0 && <div className="muted" style={{ padding: '6px 0' }}>{t('custom.noMatch')}</div>}
          </div>
        )}
      </div>

      <div className="settings-section">
        <div className="settings-section-head"><span>{t('custom.title')}</span></div>
        <p className="field-hint">{t('custom.hint')}</p>
        {list.map((c) => (
          <div key={c.id} className="list-row">
            <div className="custom-item">
              <div className="custom-name">{c.name} <Tag>{c.kind === 'acp' ? 'ACP' : 'CLI'}</Tag></div>
              <div className="acp-cmd">{c.command}</div>
            </div>
            <Button size="small" onClick={() => { setTrial(c); setTrialOut(null); setTrialPrompt(''); }}>{t('custom.try')}</Button>
            <Button size="small" type="text" danger onClick={() => void save({ customAssistants: list.filter((x) => x.id !== c.id) })}>{t('settings.remove')}</Button>
          </div>
        ))}
        <div className="custom-form">
          <Input size="small" placeholder={t('custom.name')} value={name} onChange={(e) => setName(e.target.value)} style={{ width: 160 }} />
          <Select size="small" value={kind} onChange={(v) => setKind(v)} style={{ width: 130 }} options={[{ value: 'cli', label: t('custom.kindCli') }, { value: 'acp', label: t('custom.kindAcp') }]} />
          <Input size="small" placeholder={kind === 'acp' ? 'npx -y some-acp-agent' : 'mytool --ask {prompt}'} value={command} onChange={(e) => setCommand(e.target.value)} />
          <Button size="small" disabled={!name.trim() || !command.trim()} onClick={() => { add(name.trim(), command.trim(), kind); setName(''); setCommand(''); }}>{t('custom.addManual')}</Button>
        </div>
      </div>

      <Modal open={Boolean(trial)} onCancel={() => setTrial(null)} footer={null} width={640} title={trial ? `${t('custom.try')} · ${trial.name}` : ''}>
        <div className="custom-trial">
          <Input.TextArea rows={3} placeholder={t('custom.promptPlaceholder')} value={trialPrompt} onChange={(e) => setTrialPrompt(e.target.value)} />
          <div className="custom-trial-actions">
            <Button type="primary" loading={running} disabled={!trialPrompt.trim()} onClick={() => void run()}>{t('custom.run')}</Button>
            <span className="muted">{t('custom.runHint')}</span>
          </div>
          {trialOut !== null && <pre className="custom-out">{trialOut || t('custom.emptyOut')}</pre>}
        </div>
      </Modal>
    </>
  );
}

/** 其他模型服务器地址 / 助手的其他文件夹 */
function Extras({ settings, onSaved }: { settings: Settings | null; onSaved: () => void }) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [newServer, setNewServer] = useState('');
  const [newFolder, setNewFolder] = useState('');

  const save = async (patch: Record<string, unknown>) => {
    try {
      await api.call('settings.set', patch);
      onSaved();
      message.success(t('settings.saved'));
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const servers = settings?.modelServers ?? [];
  const folders = settings?.agentFolders ?? [];

  return (
    <>
      <div className="settings-section">
        <div className="settings-section-head"><span>{t('settings.modelServers')}</span></div>
        <div className="settings-row">
          <div>
            <div className="settings-row-desc">{t('settings.modelServersDesc')}</div>
          </div>
        </div>
        {servers.map((u) => (
          <div key={u} className="list-row">
            <span className="list-row-text">{u}</span>
            <Button size="small" type="text" danger onClick={() => void save({ modelServers: servers.filter((x) => x !== u) })}>{t('settings.remove')}</Button>
          </div>
        ))}
        <div className="list-add">
          <Input size="small" placeholder="http://192.168.1.20:11434/v1" value={newServer} onChange={(e) => setNewServer(e.target.value)} />
          <Button size="small" disabled={!newServer.trim()} onClick={() => { void save({ modelServers: [...servers, newServer.trim()] }); setNewServer(''); }}>{t('settings.addAddress')}</Button>
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-section-head"><span>{t('settings.contextBudget')}</span></div>
        <div className="settings-row">
          <div>
            <div className="settings-row-title">{t('settings.contextBudgetTitle')}</div>
            <div className="settings-row-desc">{t('settings.contextBudgetDesc')}</div>
          </div>
          <InputNumber
            size="small"
            min={8000}
            max={1000000}
            step={4000}
            style={{ width: 140 }}
            value={settings?.contextBudgetChars ?? 32000}
            onChange={(v) => { if (typeof v === 'number') void save({ contextBudgetChars: v }); }}
          />
        </div>
        <div className="settings-row">
          <div>
            <div className="settings-row-title">{t('settings.compactTriggerTitle')}</div>
            <div className="settings-row-desc">{t('settings.compactTriggerDesc')}</div>
          </div>
          <InputNumber
            size="small"
            min={4000}
            max={1000000}
            step={2000}
            style={{ width: 140 }}
            value={settings?.compactTriggerChars ?? 60000}
            onChange={(v) => { if (typeof v === 'number') void save({ compactTriggerChars: v }); }}
          />
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-section-head"><span>{t('settings.agentFolders')}</span></div>
        <div className="settings-row">
          <div><div className="settings-row-desc">{t('settings.agentFoldersDesc')}</div></div>
        </div>
        {folders.map((u) => (
          <div key={u} className="list-row">
            <span className="list-row-text">{u}</span>
            <Button size="small" type="text" danger onClick={() => void save({ agentFolders: folders.filter((x) => x !== u) })}>{t('settings.remove')}</Button>
          </div>
        ))}
        <div className="list-add">
          <Input size="small" placeholder="C:\\tools\\bin" value={newFolder} onChange={(e) => setNewFolder(e.target.value)} />
          <Button size="small" onClick={async () => { const p = await api.pickFolder(); if (p) setNewFolder(p); }}>{t('settings.pick')}</Button>
          <Button size="small" disabled={!newFolder.trim()} onClick={() => { void save({ agentFolders: [...folders, newFolder.trim()] }); setNewFolder(''); }}>{t('settings.addFolder')}</Button>
        </div>
      </div>
    </>
  );
}

function ProviderRow(props: {
  status: ProviderStatus;
  open: boolean;
  onToggle: () => void;
  settings: Settings | null;
  onSaved: () => void;
}) {
  const { message } = AntApp.useApp();
  const t = useT();
  const s = props.status;
  const state = !s.installed ? (s.reason || t('settings.notInstalled')) : s.login === 'ok' ? t('settings.available') : s.login === 'required' ? t('settings.needLogin') : t('settings.installedState');

  const act = async (a: 'login' | 'install') => {
    try {
      const r = await api.providerAction(s.id, a);
      if (r.note) message.info(r.note);
      else message.success(t('settings.actionOpened'));
    } catch (e) {
      message.error(errorText(e));
    }
  };

  return (
    <div className={`provider-row ${props.open ? 'open' : ''}`}>
      <button className="provider-head" onClick={props.onToggle}>
        <span className={`provider-icon ${s.installed ? 'on' : ''}`}>{s.installed ? <CheckCircleFilled /> : <CloudDownloadOutlined />}</span>
        <span className="provider-text">
          <span className="provider-name">{PROVIDER_LABELS[s.id]}</span>
          <span className="provider-state">{state}</span>
        </span>
        <span className="provider-chevron">{props.open ? '⌄' : '›'}</span>
      </button>
      {props.open && (
        <div className="provider-detail">
          <Descriptions size="small" column={1}>
            <Descriptions.Item label={t('settings.installed')}>
              {s.installed ? <Tag className="state-tag ok">{s.version || t('settings.installed')}</Tag> : <Tag className="state-tag muted">{s.reason || t('settings.notInstalled')}</Tag>}
            </Descriptions.Item>
            <Descriptions.Item label={t('settings.login')}>
              {s.login === 'ok' ? <Tag className="state-tag ok">{t('settings.loginOk')}</Tag> : s.login === 'required' ? <Tag className="state-tag warn">{t('settings.loginRequired')}</Tag> : <Tag className="state-tag muted">{t('settings.loginUnknown')}</Tag>}
              <span className="muted" style={{ marginLeft: 8 }}>{s.loginDetail}</span>
            </Descriptions.Item>
            <Descriptions.Item label={t('settings.models')}>
              {s.models.length ? s.models.slice(0, 30).map((m) => <Tag key={m.id} className="model-tag">{m.label ? `${m.label} (${m.id})` : m.id}</Tag>) : <span className="muted">{s.modelsReason || t('settings.noModels')}</span>}
            </Descriptions.Item>
          </Descriptions>

          {s.id === 'direct' && (
            <DirectConfig settings={props.settings} onSaved={props.onSaved} />
          )}
          {s.id === 'local' && <LocalModelConfig settings={props.settings} onSaved={props.onSaved} />}
          {s.id !== 'direct' && s.id !== 'local' && providerMeta(s.id)?.unusable && (
            <div className="provider-actions"><span className="muted">{providerMeta(s.id)!.unusable}</span></div>
          )}
          {s.id !== 'direct' && s.id !== 'local' && !providerMeta(s.id)?.unusable && (
            <div className="provider-actions">
              {!s.installed && providerMeta(s.id)?.install && (
                <Button size="small" onClick={() => void act('install')}>{t('settings.installCli')}</Button>
              )}
              {!s.installed && !providerMeta(s.id)?.install && (
                <span className="muted">{t('settings.installManual')}</span>
              )}
              {s.installed && s.login !== 'ok' && providerMeta(s.id)?.login && (
                <Button size="small" type="primary" onClick={() => void act('login')}>{t('settings.goLogin')}</Button>
              )}
              {s.installed && s.login === 'ok' && <span className="muted">{t('settings.readyToUse')}</span>}
              {s.installed && providerMeta(s.id)?.plain?.noRun && (
                <span className="muted">{t('settings.runNotWired')}</span>
              )}
            </div>
          )}
          {s.id !== 'direct' && s.login === 'required' && (
            <p className="field-hint">{t('settings.loginHint')}</p>
          )}
        </div>
      )}
    </div>
  );
}

function DirectConfig({ settings, onSaved }: { settings: Settings | null; onSaved: () => void }) {
  const { message } = AntApp.useApp();
  const t = useT();
  const profiles = settings?.directProfiles ?? [];
  const active = settings?.activeDirectProfile ?? '';
  const current = profiles.find((p) => p.id === active) ?? profiles[0];
  const [baseUrl, setBaseUrl] = useState(current?.baseUrl ?? '');
  const [key, setKey] = useState(current?.apiKey ?? '');
  const [model, setModel] = useState(current?.model ?? '');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [nName, setNName] = useState('');
  const [nUrl, setNUrl] = useState('');
  const [nKey, setNKey] = useState('');
  const [nModel, setNModel] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [nModels, setNModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState<'cur' | 'new' | ''>('');

  /** 从接口的 /models 拉模型清单：拿到就给下拉选，拿不到就说清为什么（不瞎猜模型名） */
  const pullModels = async (which: 'cur' | 'new') => {
    const url = (which === 'cur' ? baseUrl : nUrl).trim();
    const k = (which === 'cur' ? key : nKey).trim();
    if (!/^https?:\/\//i.test(url)) return message.warning('先把接口地址填上（以 http 开头）');
    setFetchingModels(which);
    try {
      const r = await api.call<{ ok: boolean; models?: string[]; error?: string }>('providers.testDirect', { baseUrl: url, apiKey: k });
      if (!r.ok || !r.models?.length) return message.error(r.error ?? '这个接口没返回模型清单，只能手填模型 ID');
      if (which === 'cur') {
        setModels(r.models);
        if (!model.trim()) setModel(r.models[0]);
      } else {
        setNModels(r.models);
        if (!nModel.trim()) setNModel(r.models[0]);
      }
      message.success(`拿到 ${r.models.length} 个模型`);
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setFetchingModels('');
    }
  };

  useEffect(() => {
    setBaseUrl(current?.baseUrl ?? '');
    setKey(current?.apiKey ?? '');
    setModel(current?.model ?? '');
  }, [current?.id, current?.baseUrl, current?.apiKey, current?.model]);

  const saveCurrent = async () => {
    setSaving(true);
    try {
      await api.call('settings.set', { directBaseUrl: baseUrl.trim(), directApiKey: key.trim(), directModel: model.trim() });
      onSaved();
      message.success(t('settings.saved'));
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    if (!model.trim()) return message.warning('先填模型 ID 再测');
    setTesting(true);
    try {
      const r = await api.call<{ ok: boolean; error?: string; latencyMs?: number }>('providers.testModel', { baseUrl: baseUrl.trim(), apiKey: key.trim(), model: model.trim() });
      if (r.ok) message.success(`这个模型能用${r.latencyMs ? `（${r.latencyMs} ms）` : ''}`);
      else message.error(r.error ?? '没测通');
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setTesting(false);
    }
  };

  const activate = async (id: string) => {
    try {
      await api.call('profiles.activate', id);
      onSaved();
      message.success('已切换到这条接口');
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const remove = async (id: string) => {
    try {
      await api.call('profiles.remove', id);
      onSaved();
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const addNew = async () => {
    if (!nUrl.trim()) return message.warning('接口地址不能空');
    try {
      await api.call('profiles.save', { name: nName.trim() || nUrl.trim(), baseUrl: nUrl.trim(), apiKey: nKey.trim(), model: nModel.trim() });
      setAdding(false);
      setNName('');
      setNUrl('');
      setNKey('');
      setNModel('');
      onSaved();
      message.success('已添加，点它就能切换过去');
    } catch (e) {
      message.error(errorText(e));
    }
  };

  return (
    <div className="direct-config">
      {profiles.length > 0 && (
        <>
          <div className="field-label">已保存的接口（{profiles.length} 个）</div>
          <div className="prof-list">
            {profiles.map((p) => (
              <div key={p.id} className={`prof-row ${p.id === current?.id ? 'on' : ''}`}>
                <button className="prof-main" onClick={() => void activate(p.id)}>
                  <span className="prof-name">{p.name}{p.id === current?.id ? ' · 正在用' : ''}</span>
                  <span className="prof-url">{p.baseUrl || '（没填地址）'}</span>
                </button>
                {profiles.length > 1 && (
                  <Button size="small" type="text" danger onClick={() => void remove(p.id)}>删除</Button>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      <div className="field-label" style={{ marginTop: 10 }}>{current ? `编辑「${current.name}」` : '填一个接口'}</div>
      <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="接口地址，以 http 开头（例如 https://api.deepseek.com/v1）" />
      <label className="field-label" style={{ marginTop: 8 }}>{t('settings.apiKey')}</label>
      <Input.Password value={key} onChange={(e) => setKey(e.target.value)} placeholder="线上服务填密钥；本机 Ollama / LM Studio 留空即可" />
      <label className="field-label" style={{ marginTop: 8 }}>{t('settings.defaultModel')}</label>
      <div style={{ display: 'flex', gap: 8 }}>
        <AutoComplete
          value={model}
          onChange={(v) => setModel(v)}
          options={models.map((v) => ({ value: v }))}
          placeholder="填模型 ID，或点右边自动获取"
          style={{ flex: 1 }}
          filterOption={(input, opt) => String(opt?.value ?? '').toLowerCase().includes(input.toLowerCase())}
        />
        <Button size="small" loading={fetchingModels === 'cur'} onClick={() => void pullModels('cur')}>获取模型</Button>
      </div>
      <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
        <Button size="small" type="primary" loading={saving} onClick={() => void saveCurrent()}>{t('settings.save')}</Button>
        <Button size="small" loading={testing} disabled={!model.trim() || !baseUrl.trim()} onClick={() => void test()}>测试</Button>
      </div>

      {!adding ? (
        <button className="link-btn" style={{ marginTop: 12 }} onClick={() => setAdding(true)}>+ 再添加一个接口</button>
      ) : (
        <div className="prof-add">
          <div className="field-label">新接口</div>
          <Input value={nName} onChange={(e) => setNName(e.target.value)} placeholder="起个名字，比如「智谱」" />
          <Input value={nUrl} onChange={(e) => { setNUrl(e.target.value); setNModels([]); }} placeholder="接口地址（以 http 开头）" style={{ marginTop: 8 }} />
          <Input.Password value={nKey} onChange={(e) => setNKey(e.target.value)} placeholder="密钥" style={{ marginTop: 8 }} />
          <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
            <AutoComplete
              value={nModel}
              onChange={(v) => setNModel(v)}
              options={nModels.map((v) => ({ value: v }))}
              placeholder="模型 ID（可点右边自动获取）"
              style={{ flex: 1 }}
              filterOption={(input, opt) => String(opt?.value ?? '').toLowerCase().includes(input.toLowerCase())}
            />
            <Button size="small" loading={fetchingModels === 'new'} onClick={() => void pullModels('new')}>获取模型</Button>
          </div>
          <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
            <Button size="small" type="primary" onClick={() => void addNew()}>添加</Button>
            <Button size="small" onClick={() => setAdding(false)}>取消</Button>
          </div>
          <p className="field-hint">添加后点它就能切换；同一个助手用的是「正在用」的那条。</p>
        </div>
      )}
    </div>
  );
}

// ===== 通用 =====
function GeneralTab({ settings, onSaved }: { settings: Settings | null; onSaved: () => void }) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [locale, setLoc] = useState(getLocale());
  const [port, setPort] = useState(String(settings?.automationPort ?? 4319));
  const [auto, setAuto] = useState(settings?.automationEnabled ?? false);
  const [proxyMode, setProxyMode] = useState<'system' | 'off' | 'custom'>(settings?.proxyMode ?? 'system');
  const [proxyUrl, setProxyUrl] = useState(settings?.proxyUrl ?? '');
  const [idleSec, setIdleSec] = useState(String(Math.round((settings?.modelIdleTimeoutMs ?? 120_000) / 1000)));
  const [totalMin, setTotalMin] = useState(String(Math.round((settings?.modelTotalTimeoutMs ?? 1_800_000) / 60_000)));

  const save = async (patch: Record<string, unknown>) => {
    try {
      await api.call('settings.set', patch);
      onSaved();
      message.success(t('settings.saved'));
    } catch (e) {
      message.error(errorText(e));
    }
  };

  return (
    <div className="settings-pane">
      <h2>{t('settings.tabGeneral')}</h2>
      <div className="settings-row">
        <div><div className="settings-row-title">{t('settings.language')}</div></div>
        <Select size="small" style={{ width: 160 }} value={locale} onChange={(v) => { setLoc(v); setLocale(v); void save({ locale: v }); }} options={[{ value: 'zh-CN', label: '简体中文' }, { value: 'en', label: 'English' }]} />
      </div>
      <div className="settings-row">
        <div>
          <div className="settings-row-title">{t('settings.automation')}</div>
          <div className="settings-row-desc">{t('settings.automationDesc')}</div>
        </div>
        <Switch size="small" checked={auto} onChange={(v) => { setAuto(v); void save({ automationEnabled: v }); }} />
      </div>
      <div className="settings-row">
        <div><div className="settings-row-title">{t('settings.automationPort')}</div></div>
        <Input size="small" style={{ width: 120 }} value={port} onChange={(e) => setPort(e.target.value)} onBlur={() => void save({ automationPort: Number(port) || 4319 })} />
      </div>
      <div className="settings-row">
        <div>
          <div className="settings-row-title">出网代理</div>
          <div className="settings-row-desc">跟随系统代理：Clash / v2rayN 的「系统代理」模式必须靠它；本机与内网地址始终直连</div>
        </div>
        <Select
          size="small"
          style={{ width: 170 }}
          value={proxyMode}
          onChange={(v) => { setProxyMode(v); void save({ proxyMode: v }); }}
          options={[
            { value: 'system', label: '跟随系统代理' },
            { value: 'off', label: '直连（不用代理）' },
            { value: 'custom', label: '自定义代理' },
          ]}
        />
      </div>
      {proxyMode === 'custom' && (
        <div className="settings-row">
          <div>
            <div className="settings-row-title">代理地址</div>
            <div className="settings-row-desc">例如 http://127.0.0.1:7890</div>
          </div>
          <Input size="small" style={{ width: 220 }} value={proxyUrl} onChange={(e) => setProxyUrl(e.target.value)} onBlur={() => void save({ proxyUrl })} />
        </div>
      )}
      <div className="settings-row">
        <div>
          <div className="settings-row-title">模型卡死判定</div>
          <div className="settings-row-desc">多久没有新内容就判定卡死并中断（秒）</div>
        </div>
        <Input size="small" style={{ width: 100 }} value={idleSec} onChange={(e) => setIdleSec(e.target.value)} onBlur={() => void save({ modelIdleTimeoutMs: (Number(idleSec) || 120) * 1000 })} />
      </div>
      <div className="settings-row">
        <div>
          <div className="settings-row-title">模型总时长上限</div>
          <div className="settings-row-desc">单次调用最长多久（分钟），到点中断；长文翻译靠它放宽</div>
        </div>
        <Input size="small" style={{ width: 100 }} value={totalMin} onChange={(e) => setTotalMin(e.target.value)} onBlur={() => void save({ modelTotalTimeoutMs: (Number(totalMin) || 30) * 60_000 })} />
      </div>
      <DataDirRow />
    </div>
  );
}

/** 数据目录：显示真实路径与占用，允许换到别的盘（下次启动时复制过去） */
function DataDirRow() {
  const { message, modal } = AntApp.useApp();
  const [info, setInfo] = useState<{ dir: string; sizeBytes: number; pointer: { dir: string; from?: string } | null } | null>(null);

  const load = async () => {
    try {
      setInfo(await api.dataInfo());
    } catch {
      // 读不到就显示空
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const mb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

  const move = async () => {
    const picked = await api.pickFolder();
    if (!picked) return;
    try {
      await api.dataMove(picked);
      modal.success({
        title: '下次启动会自动搬过去',
        content: `新位置：${picked}\n\n关闭并重新打开 Bot Studio，它会把现有数据复制过去（旧的先留着，确认没问题你自己删）。`,
      });
      await load();
    } catch (e) {
      message.error(errorText(e));
    }
  };

  return (
    <div className="settings-row">
      <div style={{ minWidth: 0 }}>
        <div className="settings-row-title">数据目录</div>
        <div className="settings-row-desc">
          默认跟安装目录走（装 D 盘就存 D 盘）{info ? ` · 现在占 ${mb(info.sizeBytes)}` : ''}
        </div>
        <div className="data-dir-path" title={info?.dir}>{info?.dir ?? '（读取中…）'}</div>
        {info?.pointer?.dir && info.pointer.dir !== info.dir && (
          <div className="field-hint">已设为 {info.pointer.dir}，重启后生效</div>
        )}
      </div>
      <div className="data-dir-actions">
        <Button size="small" onClick={() => info && void api.openPath(info.dir)}>打开</Button>
        <Button size="small" onClick={() => void move()}>换个盘</Button>
      </div>
    </div>
  );
}

// ===== 外观 / 个性 =====
function AppearanceTab({ settings, onSaved }: { settings: Settings | null; onSaved: () => void }) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [theme, setTheme] = useState<Settings['theme']>(settings?.theme ?? 'dark');
  const [logo, setLogo] = useState(settings?.logoColor ?? '#8b6cf6');
  const [bubble, setBubble] = useState(settings?.bubbleColor ?? '#8b6cf6');

  useEffect(() => {
    setTheme(settings?.theme ?? 'dark');
    setLogo(settings?.logoColor ?? '#8b6cf6');
    setBubble(settings?.bubbleColor ?? '#8b6cf6');
  }, [settings]);

  const save = async (patch: Record<string, unknown>) => {
    try {
      await api.call('settings.set', patch);
      if (patch.theme) window.dispatchEvent(new CustomEvent('bot-theme', { detail: patch.theme }));
      if (typeof patch.logoColor === 'string') document.documentElement.style.setProperty('--logo-color', patch.logoColor);
      if (typeof patch.bubbleColor === 'string') document.documentElement.style.setProperty('--bubble', patch.bubbleColor);
      onSaved();
      message.success(t('settings.saved'));
    } catch (e) {
      message.error(errorText(e));
    }
  };

  return (
    <div className="settings-pane">
      <h2>{t('settings.tabAppearance')}</h2>

      <div className="settings-row">
        <div>
          <div className="settings-row-title">{t('settings.theme')}</div>
          <div className="settings-row-desc">{t('settings.themeDesc')}</div>
        </div>
        <Select
          size="small"
          style={{ width: 160 }}
          value={theme}
          onChange={(v) => { setTheme(v); void save({ theme: v }); }}
          options={[
            { value: 'system', label: t('settings.themeSystem') },
            { value: 'light', label: t('settings.themeLight') },
            { value: 'dark', label: t('settings.themeDark') },
          ]}
        />
      </div>

      <div className="settings-row">
        <div>
          <div className="settings-row-title">{t('settings.logoColor')}</div>
          <div className="settings-row-desc">{t('settings.logoColorDesc')}</div>
        </div>
        <div className="color-swatches">
          {LOGO_COLORS.map((c) => (
            <button
              key={c.value}
              className={`color-swatch ${logo === c.value ? 'on' : ''}`}
              style={{ background: c.value }}
              title={c.label}
              aria-label={c.label}
              onClick={() => { setLogo(c.value); void save({ logoColor: c.value }); }}
            />
          ))}
        </div>
      </div>

      <div className="settings-row">
        <div>
          <div className="settings-row-title">{t('settings.bubbleColor')}</div>
          <div className="settings-row-desc">{t('settings.bubbleColorDesc')}</div>
        </div>
        <div className="color-swatches">
          {LOGO_COLORS.map((c) => (
            <button
              key={c.value}
              className={`color-swatch ${bubble === c.value ? 'on' : ''}`}
              style={{ background: c.value }}
              title={c.label}
              aria-label={c.label}
              onClick={() => { setBubble(c.value); void save({ bubbleColor: c.value }); }}
            />
          ))}
        </div>
      </div>
      <p className="field-hint">{t('settings.appearanceHint')}</p>
    </div>
  );
}

// ===== 通知 =====
function NotificationsTab({ settings, onSaved }: { settings: Settings | null; onSaved: () => void }) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [desktop, setDesktop] = useState(settings?.desktopNotifications ?? true);
  const [preview, setPreview] = useState(settings?.notificationPreview ?? true);

  useEffect(() => {
    setDesktop(settings?.desktopNotifications ?? true);
    setPreview(settings?.notificationPreview ?? true);
  }, [settings]);

  const save = async (patch: Record<string, unknown>) => {
    try {
      await api.call('settings.set', patch);
      onSaved();
      message.success(t('settings.saved'));
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const test = async () => {
    try {
      await api.testNotification();
      message.success(t('settings.testNotificationSent'));
    } catch (e) {
      message.error(errorText(e));
    }
  };

  return (
    <div className="settings-pane">
      <h2>{t('settings.tabNotifications')}</h2>

      <div className="settings-row">
        <div>
          <div className="settings-row-title">{t('settings.desktopNotifications')}</div>
          <div className="settings-row-desc">{t('settings.desktopNotificationsDesc')}</div>
        </div>
        <Switch size="small" checked={desktop} onChange={(v) => { setDesktop(v); void save({ desktopNotifications: v }); }} />
      </div>

      <div className="settings-row">
        <div>
          <div className="settings-row-title">{t('settings.notificationPreview')}</div>
          <div className="settings-row-desc">{t('settings.notificationPreviewDesc')}</div>
        </div>
        <Switch size="small" checked={preview} disabled={!desktop} onChange={(v) => { setPreview(v); void save({ notificationPreview: v }); }} />
      </div>

      <div className="settings-row">
        <div>
          <div className="settings-row-title">{t('settings.testNotification')}</div>
          <div className="settings-row-desc">{t('settings.testNotificationDesc')}</div>
        </div>
        <Button size="small" onClick={() => void test()}>{t('settings.testNotificationAction')}</Button>
      </div>

      <p className="field-hint">{t('settings.notificationHint')}</p>
    </div>
  );
}

// ===== 助手 =====
function AssistantTab(props: { agents: AgentView[]; settings: Settings | null; onSaved: () => void; onOpenSchedule: () => void }) {
  const t = useT();
  return (
    <div className="settings-pane">
      <h2>{t('settings.groupAssistant')}</h2>
      <div className="settings-row">
        <div>
          <div className="settings-row-title">{t('settings.assistantDefaults')}</div>
          <div className="settings-row-desc">{t('settings.assistantDefaultsDesc')}</div>
        </div>
        <span className="muted">{props.agents.length} {t('settings.assistants')}</span>
      </div>
      <div className="settings-row">
        <div>
          <div className="settings-row-title">{t('settings.automations')}</div>
          <div className="settings-row-desc">{t('settings.automationsDesc')}</div>
        </div>
        <Button size="small" icon={<ClockCircleOutlined />} onClick={props.onOpenSchedule}>{t('settings.openSchedule')}</Button>
      </div>
      <div className="settings-section">
        <div className="settings-section-head"><span>{t('settings.members')}</span></div>
        {props.agents.map((a) => (
          <div key={a.id} className="settings-row compact">
            <div><div className="settings-row-title">{a.name}</div><div className="settings-row-desc">{a.title || a.description || ''}</div></div>
            <Tag>{a.provider}</Tag>
          </div>
        ))}
        {props.agents.length === 0 && <div className="muted">{t('settings.noAgents')}</div>}
      </div>
    </div>
  );
}

// ===== 关于 =====
function AboutTab() {
  const t = useT();
  return (
    <div className="settings-pane">
      <h2>{t('settings.tabAbout')}</h2>
      <div className="settings-row"><div><div className="settings-row-title">{t('settings.version')}</div></div><span className="muted">v{APP_VERSION}</span></div>
      <div className="settings-row"><div><div className="settings-row-title">{t('settings.stack')}</div></div><span className="muted">Electron + React + Ant Design · SQLite</span></div>
      <p className="field-hint">{t('settings.aboutNote')}</p>
    </div>
  );
}