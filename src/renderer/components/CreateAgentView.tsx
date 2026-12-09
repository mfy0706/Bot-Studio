// 创建助手页：先选模板 → 命名 → 写用途 → 选模型 → 创建。
// 不预置任何"默认助手"：名字、岗位都由老板自己定，模板只是起点。
import { useEffect, useMemo, useState } from 'react';
import { App as AntApp, AutoComplete, Button, Collapse, Form, Input, Select } from 'antd';
import { CheckOutlined, RobotOutlined } from '@ant-design/icons';
import type { AgentConfig, AgentTemplate, DirectProfile, ProviderId, ProviderStatus } from '@shared/types';
import { PROVIDER_LABELS, SELECTABLE_PROVIDERS } from '@shared/labels';
import { api, errorText } from '../api';
import { useT } from '../i18n';

const COLORS = ['#8b6cf6', '#60a5fa', '#4ade80', '#fb923c', '#f472b6', '#facc15', '#22d3ee', '#a3a3a3'];

/** Bot 只能用 CLI 驱动：内置接口 / 本地模型不算"用工具干活" */
const CLI_PROVIDERS: ProviderId[] = ['workbuddy', 'trae', 'claude-cli', 'qwenwork', 'codex-app-server', 'opencode'];

interface Props {
  templates: AgentTemplate[];
  defaults: { provider: ProviderId; model: string };
  /** assistant = 助手（模型接口）；bot = 由 CLI 干活、你在 Studio 里看内容 */
  kind?: 'assistant' | 'bot';
  /** 还没有任何助手时显示"创建第一个助手" */
  empty?: boolean;
  onCreated: (agent: AgentConfig) => void;
  onCancel?: () => void;
}

export function CreateAgentView({ templates, defaults, kind = 'assistant', empty, onCreated, onCancel }: Props) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [title, setTitle] = useState('');
  const pickProvider = (want: ProviderId): ProviderId =>
    kind === 'bot'
      ? (CLI_PROVIDERS.includes(want) ? want : CLI_PROVIDERS[0])
      : ((SELECTABLE_PROVIDERS as ProviderId[]).includes(want) ? want : 'direct');
  const [provider, setProvider] = useState<ProviderId>(pickProvider(defaults.provider));
  const [model, setModel] = useState(defaults.model);
  const [color, setColor] = useState(COLORS[0]);
  const [access, setAccess] = useState<'workspace' | 'ask' | 'full'>('ask');
  const [workspace, setWorkspace] = useState('');
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [catalog, setCatalog] = useState<ProviderStatus[] | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [profiles, setProfiles] = useState<DirectProfile[]>([]);
  const [profileId, setProfileId] = useState('');
  const [testing, setTesting] = useState(false);
  const [profileModels, setProfileModels] = useState<string[] | null>(null);

  // 助手可以绑不同的接口：先拿接口清单，再按所选接口列模型
  useEffect(() => {
    void api.call<{ directProfiles: DirectProfile[]; activeDirectProfile: string }>('settings.get')
      .then((s) => {
        setProfiles(s.directProfiles ?? []);
        setProfileId((cur) => cur || s.activeDirectProfile || s.directProfiles?.[0]?.id || '');
      })
      .catch(() => setProfiles([]));
  }, []);

  /** 本机/局域网的模型服务（Ollama 常跑在另一台机器上，192.168.x 也算） */
  const isLocalBase = (u?: string) => {
    if (!u) return false;
    try {
      const h = new URL(u).hostname;
      return h === 'localhost' || h === '0.0.0.0' || h === '[::1]' || h === '::1' || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
    } catch {
      return false;
    }
  };
  /** 选「本地模型」时只用本机那几条接口 */
  const shownProfiles = provider === 'local' ? profiles.filter((p) => isLocalBase(p.baseUrl)) : profiles;

  // 选「本地模型」时自动绑到保存过的本机接口；没有也能用（后端默认走 11434）
  useEffect(() => {
    if (provider !== 'local') return;
    const local = profiles.find((p) => isLocalBase(p.baseUrl));
    setProfileId((cur) => (cur && profiles.some((p) => p.id === cur && isLocalBase(p.baseUrl)) ? cur : (local?.id ?? '')));
  }, [provider, profiles]);

  useEffect(() => {
    if ((provider !== 'direct' && provider !== 'local') || !profileId) { setProfileModels(null); return; }
    let alive = true;
    setProfileModels(null);
    void api.call<string[]>('profiles.models', profileId)
      .then((list) => {
        if (!alive) return;
        setProfileModels(list);
        const own = profiles.find((p) => p.id === profileId);
        setModel((cur) => (list.includes(cur) ? cur : (own?.model && list.includes(own.model) ? own.model : (list[0] ?? cur))));
      })
      .catch(() => { if (alive) setProfileModels([]); });
    return () => { alive = false; };
  }, [provider, profileId, profiles]);

  const selectedProvider = catalog?.find((p) => p.id === provider);
  const modelOptions = ((provider === 'direct' || provider === 'local') && profileModels
    ? profileModels.map((id) => ({ value: id, label: id }))
    : (selectedProvider?.models ?? []).map((m) => ({
        value: m.id,
        label: m.label ? `${m.label} · ${m.id}` : m.id,
      })));
  const modelHint = selectedProvider && selectedProvider.models.length === 0
    ? (selectedProvider.modelsReason || t('create.modelNoList'))
    : '';

  // 模型清单从服务商实时拿（CLI 官方清单 / 接口 /models），不写死
  useEffect(() => {
    let alive = true;
    setLoadingModels(true);
    void api.call<ProviderStatus[]>('providers.catalog')
      .then((rows) => { if (alive) setCatalog(rows); })
      .catch(() => { if (alive) setCatalog([]); })
      .finally(() => { if (alive) setLoadingModels(false); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    setProvider(pickProvider(defaults.provider));
    setModel(defaults.model);
  }, [defaults.provider, defaults.model]);

  const picked = useMemo(() => templates.find((x) => x.id === templateId) ?? null, [templates, templateId]);

  const applyTemplate = (tpl: AgentTemplate) => {
    setTemplateId(tpl.id === templateId ? null : tpl.id);
    if (tpl.id === templateId) return;
    if (!name.trim() || name === picked?.name) setName(tpl.name);
    setTitle(tpl.title ?? '');
    setDescription(tpl.description ?? '');
    setInstructions(tpl.instructions ?? '');
    if (tpl.color) setColor(tpl.color);
    if (tpl.access) setAccess(tpl.access);
  };

  /** 建之前先试一句：能回答才算这个模型真能用（命令行驱动只报安装/启动探测结果） */
  const testModel = async () => {
    if (!model.trim()) return message.warning(t('create.testNeedModel'));
    setTesting(true);
    try {
      const r = await api.call<{ ok: boolean; error?: string; latencyMs?: number; note?: string }>('providers.testModel', {
        provider,
        profileId: provider === 'direct' ? profileId : undefined,
        model: model.trim(),
      });
      if (r.ok) message.success(`${t('create.testOk')}${r.latencyMs ? `（${r.latencyMs} ms）` : ''}`);
      else message.error(r.error ?? t('create.testFail'));
      if (r.note) message.info(r.note);
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setTesting(false);
    }
  };

  const create = async () => {
    const n = name.trim();
    if (!n) return message.warning(t('create.needName'));
    if (!workspace.trim()) return message.warning(t('create.needWorkspace'));
    setSaving(true);
    try {
      const a = await api.call<AgentConfig>('agents.create', {
        name: n,
        kind,
        title: title.trim() || undefined,
        description: description.trim() || undefined,
        instructions: instructions.trim() || undefined,
        provider,
        model: model.trim() || undefined,
        profileId: provider === 'direct' ? (profileId || undefined) : undefined,
        access,
        workspacePath: workspace.trim(),
      });
      message.success(t('create.done'));
      onCreated(a);
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="main create-view">
      <div className="chat-head">
        <span className="name">{empty ? t(kind === 'bot' ? 'create.botFirstTitle' : 'create.firstTitle') : t(kind === 'bot' ? 'create.botTitle' : 'create.title')}</span>
        {onCancel && <div className="right"><Button size="small" type="text" onClick={onCancel}>{t('create.cancel')}</Button></div>}
      </div>

      <div className="chat-scroll">
        <div className="create-wrap">
          <div className="create-tip">
            {kind === 'bot' ? t('create.botHint') : '不知道要建几个？建一个就够，然后跟它说「帮我搭个团队」，它会自己建人，你只点同意。'}
          </div>
          <div className="create-hero">
            <div className="create-avatar" style={{ background: color }}>{name.trim().slice(0, 1).toUpperCase() || <RobotOutlined />}</div>
            <div className="create-colors">
              {COLORS.map((c) => (
                <button
                  key={c}
                  className={`color-dot ${c === color ? 'on' : ''}`}
                  style={{ background: c }}
                  onClick={() => setColor(c)}
                  aria-label={c}
                >
                  {c === color ? <CheckOutlined /> : null}
                </button>
              ))}
            </div>
          </div>

          <Form layout="vertical" requiredMark={false} onFinish={() => void create()}>
            <Form.Item label={t('create.name')} required>
              <Input
                size="large"
                value={name}
                onChange={(e) => setName(e.target.value.slice(0, 80))}
                placeholder={t('create.namePlaceholder')}
                autoFocus
              />
            </Form.Item>

            <Form.Item label={t('create.purpose')}>
              <Input.TextArea
                value={description}
                onChange={(e) => setDescription(e.target.value.slice(0, 2_000))}
                placeholder={t('create.purposePlaceholder')}
                autoSize={{ minRows: 3, maxRows: 6 }}
              />
            </Form.Item>

            <Form.Item label={t('create.model')}>
              <div className="create-model">
                <Select
                  value={provider}
                  onChange={(v) => setProvider(v as ProviderId)}
                  options={(kind === 'bot' ? CLI_PROVIDERS : (SELECTABLE_PROVIDERS as ProviderId[])).map((value) => ({ value, label: PROVIDER_LABELS[value] }))}
                  popupMatchSelectWidth={false}
                  style={{ width: 200 }}
                />
                {(provider === 'direct' || provider === 'local') && shownProfiles.length > 0 && (
                  <Select
                    value={profileId}
                    onChange={(v) => setProfileId(v)}
                    options={shownProfiles.map((p) => ({ value: p.id, label: p.name }))}
                    popupMatchSelectWidth={false}
                    style={{ width: 180 }}
                    placeholder={t('create.profile')}
                  />
                )}
                <AutoComplete
                  value={model}
                  onChange={(v) => setModel(String(v).slice(0, 200))}
                  options={modelOptions}
                  allowClear
                  style={{ flex: 1 }}
                  placeholder={loadingModels ? t('create.modelLoading') : (modelHint || t('create.modelPlaceholder'))}
                />
                <Button loading={testing} disabled={!model.trim()} onClick={() => void testModel()}>{t('create.test')}</Button>
              </div>
            </Form.Item>

            <Form.Item label={t('create.workspace')} required extra={t('create.workspaceHint')}>
              <div className="create-model">
                <Input value={workspace} readOnly placeholder={t('create.workspacePlaceholder')} style={{ flex: 1 }} />
                <Button onClick={async () => { const p = await api.pickFolder(); if (p) setWorkspace(p); }}>{t('create.pickFolder')}</Button>
              </div>
            </Form.Item>

            <Form.Item label={t('create.template')} extra={t('create.templateHint')}>
              <div className="tpl-grid">
                {templates.map((tpl) => (
                  <button
                    type="button"
                    key={tpl.id}
                    className={`tpl-card ${templateId === tpl.id ? 'on' : ''}`}
                    onClick={() => applyTemplate(tpl)}
                  >
                    <span className="tpl-icon" style={{ background: tpl.color || '#8b6cf6' }}>{tpl.name.slice(0, 1)}</span>
                    <span className="tpl-body">
                      <span className="tpl-name">{tpl.name}{tpl.builtin ? '' : ` · ${t('create.mine')}`}</span>
                      <span className="tpl-desc">{tpl.description || tpl.title || ''}</span>
                    </span>
                  </button>
                ))}
              </div>
            </Form.Item>

            <Collapse
              ghost
              size="small"
              className="create-advanced"
              items={[{
                key: 'instructions',
                label: t('create.advanced'),
                children: (
                  <>
                    <Form.Item label={t('create.access')} style={{ marginBottom: 12 }}>
                      <Select
                        value={access}
                        onChange={(v) => setAccess(v as 'workspace' | 'ask' | 'full')}
                        style={{ width: 260 }}
                        options={[
                          { value: 'workspace', label: t('create.accessWorkspace') },
                          { value: 'ask', label: t('create.accessAsk') },
                          { value: 'full', label: t('create.accessFull') },
                        ]}
                      />
                    </Form.Item>
                    <Form.Item label={t('create.instructions')} extra={t('create.instructionsHint')} style={{ marginBottom: 0 }}>
                      <Input.TextArea
                        value={instructions}
                        onChange={(e) => setInstructions(e.target.value.slice(0, 20_000))}
                        autoSize={{ minRows: 5, maxRows: 14 }}
                        placeholder={t('create.instructionsPlaceholder')}
                      />
                    </Form.Item>
                  </>
                ),
              }]}
            />
          </Form>
        </div>
      </div>

      <div className="create-footer">
        <Button type="primary" size="large" loading={saving} disabled={!name.trim()} onClick={() => void create()}>
          {kind === 'bot' ? t('create.botButton') : (empty ? t('create.firstButton') : t('create.button'))}
        </Button>
      </div>
    </section>
  );
}