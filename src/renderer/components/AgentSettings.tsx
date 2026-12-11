import { useEffect, useRef, useState, type RefObject } from 'react';
import { App as AntApp, Alert, AutoComplete, Button, Form, Input, InputNumber, Popconfirm, Radio, Select, Space, Switch, Tabs, Tag, Tour, Typography } from 'antd';
import type { TourProps } from 'antd';
import type { AccessLevel, AgentConfig, DirectProfile, LearnCandidate, ProviderId, SkillFile, SkillSummary, TaskDiff, UsageOverview } from '@shared/types';
import { SELECTABLE_PROVIDERS } from '@shared/labels';
import { accessLabel, providerLabel, useT } from '../i18n';
import { api, errorText } from '../api';

interface Props {
  agent: AgentConfig | null; // null = 新建
  defaults: { provider: ProviderId; model: string };
  onSaved: () => void;
  initialTab?: 'basic' | 'memory' | 'skills';
}

export function AgentSettings({ agent, defaults, onSaved, initialTab }: Props) {
  const t = useT();
  return (
    <Tabs
      size="small"
      defaultActiveKey={initialTab ?? 'basic'}
      items={[
        { key: 'basic', label: t('agent.tabBasic'), children: <BasicTab agent={agent} defaults={defaults} onSaved={onSaved} /> },
        ...(agent ? [
          { key: 'memory', label: t('agent.tabMemory'), children: <MemoryTab agent={agent} /> },
          { key: 'skills', label: t('agent.tabSkills'), children: <SkillsTab agent={agent} /> },
          { key: 'sandbox', label: t('agent.tabSandbox'), children: <SandboxTab agent={agent} /> },
        ] : []),
      ]}
    />
  );
}

const ACCESS_HELP_KEY: Record<AccessLevel, string> = { workspace: 'access.workspace.help', ask: 'access.ask.help', full: 'access.full.help' };

function BasicTab({ agent, defaults, onSaved }: Props) {
  const t = useT();
  const { message } = AntApp.useApp();
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<{ name: string; title?: string; description?: string; instructions?: string; provider: ProviderId; model: string; profileId?: string; access: AccessLevel; additionalFolders: string[]; allowAutomation: boolean; contextBudgetChars?: number | null; compactTriggerChars?: number | null; maxToolRounds?: number | null; autoContinue?: boolean }>();
  const [profiles, setProfiles] = useState<DirectProfile[]>([]);
  /** 全局上下文预算/压缩触发线/步数上限：给"跟全局"的占位提示用 */
  const [globalBudget, setGlobalBudget] = useState<number | null>(null);
  const [globalTrigger, setGlobalTrigger] = useState<number | null>(null);
  const [globalRounds, setGlobalRounds] = useState<number | null>(null);
  const [models, setModels] = useState<string[]>([]);
  /** 这个助手在本机的累计用量（查不到就显示 —，不影响设置） */
  const [usage, setUsage] = useState<{ inputTokens: number; outputTokens: number; turns: number } | null>(null);
  /** 新手分步引导：第一次进这页自动弹（看过记住）；底部「重看新手引导」随时再看 */
  const budgetRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const roundsRef = useRef<HTMLDivElement>(null);
  const autoRef = useRef<HTMLDivElement>(null);
  const [tourOpen, setTourOpen] = useState(false);
  useEffect(() => {
    if (!localStorage.getItem('bs.tourAgentSettings')) setTourOpen(true);
  }, []);
  const at = (ref: RefObject<HTMLDivElement | null>) => () => ref.current as HTMLElement;
  const tourSteps: TourProps['steps'] = [
    { title: t('tour.s1.title'), description: t('tour.s1.desc'), target: at(budgetRef) },
    { title: t('tour.s2.title'), description: t('tour.s2.desc'), target: at(triggerRef) },
    { title: t('tour.s3.title'), description: t('tour.s3.desc'), target: at(roundsRef) },
    { title: t('tour.s4.title'), description: t('tour.s4.desc'), target: at(autoRef) },
    { title: t('tour.s5.title'), description: t('tour.s5.desc'), target: null },
  ];

  useEffect(() => {
    const id = agent?.id;
    if (!id) return;
    let alive = true;
    void api.call<UsageOverview>('usage.overview', 1)
      .then((o) => {
        if (!alive) return;
        const row = o.byAgent.find((x) => x.agentId === id);
        setUsage(row ? { inputTokens: row.inputTokens, outputTokens: row.outputTokens, turns: row.turns } : { inputTokens: 0, outputTokens: 0, turns: 0 });
      })
      .catch(() => { if (alive) setUsage(null); });
    return () => { alive = false; };
  }, [agent?.id]);

  useEffect(() => {
    void api.call<{ directProfiles: DirectProfile[]; contextBudgetChars?: number; compactTriggerChars?: number; maxToolRounds?: number }>('settings.get')
      .then((s) => {
        setProfiles(s.directProfiles ?? []);
        setGlobalBudget(s.contextBudgetChars ?? null);
        setGlobalTrigger(s.compactTriggerChars ?? null);
        setGlobalRounds(s.maxToolRounds ?? null);
      })
      .catch(() => setProfiles([]));
  }, []);

  useEffect(() => {
    form.setFieldsValue(agent ? {
      name: agent.name, title: agent.title, description: agent.description, instructions: agent.instructions, provider: agent.provider, model: agent.model, profileId: agent.profileId, access: agent.access, additionalFolders: agent.additionalFolders, allowAutomation: agent.allowAutomation, contextBudgetChars: agent.contextBudgetChars ?? null, compactTriggerChars: agent.compactTriggerChars ?? null, maxToolRounds: agent.maxToolRounds ?? null, autoContinue: agent.autoContinue === true,
    } : { name: '', provider: defaults.provider, model: defaults.model, profileId: undefined, access: 'ask', additionalFolders: [], allowAutomation: false, contextBudgetChars: null, compactTriggerChars: null, maxToolRounds: null, autoContinue: false });
  }, [agent, defaults, form]);

  const watchProvider = Form.useWatch('provider', form) ?? 'direct';
  const watchProfile = Form.useWatch('profileId', form) ?? '';
  useEffect(() => {
    if (watchProvider !== 'direct' || !watchProfile) { setModels([]); return; }
    let alive = true;
    void api.call<string[]>('profiles.models', watchProfile).then((list) => { if (alive) setModels(list); }).catch(() => { if (alive) setModels([]); });
    return () => { alive = false; };
  }, [watchProvider, watchProfile]);

  const save = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      if (agent) await api.call('agents.update', agent.id, v);
      else await api.call('agents.create', v);
      onSaved();
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  const access = Form.useWatch('access', form) ?? 'ask';

  /** 换工作区：把记忆/技能/插件复制到新目录，旧目录保留 */
  const changeWorkspace = async () => {
    if (!agent) return;
    try {
      const picked = await api.pickFolder();
      if (!picked) return;
      await api.call('agents.workspace.change', agent.id, picked);
      message.success(t('agent.workspaceChanged'));
      onSaved();
    } catch (e) {
      message.error(errorText(e));
    }
  };

  return (
    <Form form={form} layout="vertical" requiredMark={false}>
      <Form.Item name="name" label={t('agent.name')} rules={[{ required: true, message: t('agent.nameRequired') }]}><Input maxLength={40} placeholder={t('agent.namePh')} /></Form.Item>
      <Form.Item name="title" label={t('agent.title')}><Input maxLength={60} placeholder={t('agent.titlePh')} /></Form.Item>
      <Form.Item name="description" label={t('agent.desc')}><Input.TextArea rows={2} maxLength={400} /></Form.Item>
      <Form.Item name="instructions" label={t('agent.instructions')}><Input.TextArea rows={7} maxLength={20000} placeholder={t('agent.instructionsPh')} /></Form.Item>
      <Space style={{ display: 'flex' }} align="start" wrap>
        <Form.Item name="provider" label={t('agent.provider')} rules={[{ required: true }]} style={{ width: 260 }}>
          <Select options={SELECTABLE_PROVIDERS.map((p) => ({ value: p, label: providerLabel(p) }))} />
        </Form.Item>
        {watchProvider === 'direct' && (
          <Form.Item name="profileId" label={t('agent.profile')} style={{ width: 240 }}>
            <Select allowClear options={profiles.map((p) => ({ value: p.id, label: p.name }))} placeholder={t('agent.profileHint')} />
          </Form.Item>
        )}
        <Form.Item name="model" label={t('agent.model')} style={{ width: 240 }}>
          <AutoComplete options={models.map((id) => ({ value: id }))} placeholder={t('agent.modelPh')} />
        </Form.Item>
        <div ref={budgetRef}>
          <Form.Item name="contextBudgetChars" label={t('agent.contextBudget')} style={{ width: 220 }} extra={t('agent.contextBudgetHelp')}>
            <InputNumber
              min={4000}
              max={1000000}
              step={4000}
              placeholder={globalBudget ? t('agent.contextBudgetPh', { global: globalBudget.toLocaleString('zh-CN') }) : t('agent.contextBudgetPh')}
            />
          </Form.Item>
        </div>
        <div ref={triggerRef}>
          <Form.Item name="compactTriggerChars" label={t('agent.compactTrigger')} style={{ width: 220 }} extra={t('agent.compactTriggerHelp')}>
            <InputNumber
              min={4000}
              max={1000000}
              step={2000}
              placeholder={globalTrigger ? t('agent.compactTriggerPh', { global: globalTrigger.toLocaleString('zh-CN') }) : t('agent.compactTriggerPh')}
            />
          </Form.Item>
        </div>
        <div ref={roundsRef}>
          <Form.Item name="maxToolRounds" label={t('agent.maxRounds')} style={{ width: 200 }} extra={t('agent.maxRoundsHelp')}>
            <InputNumber
              min={4}
              max={200}
              step={4}
              placeholder={globalRounds ? t('agent.maxRoundsPh', { global: String(globalRounds) }) : t('agent.maxRoundsPh')}
            />
          </Form.Item>
        </div>
        <div ref={autoRef}>
          <Form.Item name="autoContinue" label={t('agent.autoContinue')} valuePropName="checked" extra={t('agent.autoContinueHelp')}>
            <Switch />
          </Form.Item>
        </div>
      </Space>
      <Form.Item name="access" label={t('agent.access')} extra={t(ACCESS_HELP_KEY[access])}>
        <Radio.Group>{(['workspace', 'ask', 'full'] as AccessLevel[]).map((k) => <Radio key={k} value={k}>{accessLabel(k)}</Radio>)}</Radio.Group>
      </Form.Item>
      <Form.Item name="additionalFolders" label={t('agent.folders')}><Select mode="tags" placeholder={t('agent.foldersPh')} tokenSeparators={[',', ';', '\n']} /></Form.Item>
      <Form.Item name="allowAutomation" valuePropName="checked" label={t('agent.allowAutomation')} extra={t('agent.allowAutomationHelp')}><Switch /></Form.Item>
      {agent && (
        <Form.Item label={t('agent.workspace')} extra={t('agent.workspaceHelp')}>
          <Space.Compact style={{ width: '100%' }}>
            <Input readOnly value={agent.workspacePath} title={agent.workspacePath} />
            <Button onClick={() => void api.revealPath(agent.workspacePath)}>{t('agent.workspaceOpen')}</Button>
            <Button type="primary" ghost onClick={() => void changeWorkspace()}>{t('agent.workspaceChange')}</Button>
          </Space.Compact>
        </Form.Item>
      )}
      {agent && <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>{t('agent.id')}：{agent.id}<br />{t('agent.usage')}：{usage ? `${t('usage.inOut', { input: usage.inputTokens.toLocaleString('zh-CN'), output: usage.outputTokens.toLocaleString('zh-CN'), turns: String(usage.turns) })}` : '—'}</Typography.Paragraph>}
      <Alert type="info" showIcon style={{ marginBottom: 16 }} message={`${t('agent.accessInfo')} `} />
      <Space style={{ display: 'flex', justifyContent: 'space-between' }}>
        <Space size="small">
          {agent ? (
            <Popconfirm title={t('agent.deleteConfirm')} onConfirm={async () => { await api.call('agents.delete', agent.id).catch((e) => message.error(errorText(e))); onSaved(); }}><Button danger>{t('agent.delete')}</Button></Popconfirm>
          ) : null}
          <Button size="small" type="text" onClick={() => setTourOpen(true)}>{t('tour.rerun')}</Button>
        </Space>
        <Space>
          <Button onClick={onSaved}>{t('agent.cancel')}</Button>
          <Button type="primary" loading={saving} onClick={() => void save()}>{agent ? t('agent.save') : t('agent.create')}</Button>
        </Space>
      </Space>
      <Tour
        open={tourOpen}
        steps={tourSteps}
        zIndex={2000}
        onClose={() => {
          setTourOpen(false);
          localStorage.setItem('bs.tourAgentSettings', '1');
        }}
      />
    </Form>
  );
}

function MemoryTab({ agent }: { agent: AgentConfig }) {
  const t = useT();
  const { message } = AntApp.useApp();
  const [path, setPath] = useState('');
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [cands, setCands] = useState<LearnCandidate[]>([]);
  const loadMemory = () => api.call<{ path: string; content: string }>('agents.memory.get', agent.id).then((r) => { setPath(r.path); setText(r.content); }).catch((e) => message.error(errorText(e)));
  const loadCands = () => api.call<LearnCandidate[]>('learn.list', agent.id, 'pending').then(setCands).catch(() => setCands([]));
  useEffect(() => {
    void loadMemory();
    void loadCands();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.id]);
  const decide = async (id: string, kind: 'accept' | 'ignore') => {
    try {
      await api.call(kind === 'accept' ? 'learn.accept' : 'learn.ignore', id);
      message.success(kind === 'accept' ? t('agent.learnAccepted') : t('agent.learnIgnored'));
      await Promise.all([loadCands(), loadMemory()]);
    } catch (e) {
      message.error(errorText(e));
    }
  };
  return (
    <div>
      {cands.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>{t('agent.learnHelp')}</Typography.Paragraph>
          {cands.map((c) => (
            <div key={c.id} style={{ border: '1px solid var(--line, rgba(128,128,128,0.25))', borderRadius: 8, padding: 10, marginBottom: 8 }}>
              <Typography.Text>{c.text}</Typography.Text>
              <div style={{ marginTop: 4 }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>{t('agent.learnFrom')}{c.source}{c.quote ? ` · ${c.quote}` : ''}</Typography.Text>
              </div>
              <Space style={{ marginTop: 8 }}>
                <Button size="small" type="primary" onClick={() => void decide(c.id, 'accept')}>{t('agent.learnAccept')}</Button>
                <Button size="small" onClick={() => void decide(c.id, 'ignore')}>{t('agent.learnIgnore')}</Button>
              </Space>
            </div>
          ))}
        </div>
      )}
      <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>{t('agent.memoryHelp')}<br />{t('agent.memoryPath')}{path}</Typography.Paragraph>
      <Input.TextArea rows={16} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('agent.memoryEmpty')} />
      <div style={{ marginTop: 12, textAlign: 'right' }}>
        <Button type="primary" loading={saving} onClick={async () => { setSaving(true); try { await api.call('agents.memory.set', agent.id, text); message.success(t('settings.saved')); } catch (e) { message.error(errorText(e)); } finally { setSaving(false); } }}>{t('agent.save')}</Button>
      </div>
    </div>
  );
}

/**
 * 会话沙箱：没进任务的助手/Bot，干活在一个跨轮复用的 git 副本里，主仓库不动。
 * 这里只做三件事：看改了哪些文件、把改动合并回主仓库、丢弃这个沙箱。
 */
function SandboxTab({ agent }: { agent: AgentConfig }) {
  const t = useT();
  const { message } = AntApp.useApp();
  const [diffs, setDiffs] = useState<TaskDiff[]>([]);
  const [busy, setBusy] = useState(false);
  const load = () => api.call<TaskDiff[]>('worktrees.session', agent.id).then(setDiffs).catch((e) => message.error(errorText(e)));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.id]);
  const act = async (kind: 'merge' | 'remove') => {
    setBusy(true);
    try {
      if (kind === 'merge') {
        const r = await api.call<{ ok: boolean; detail: string }>('worktrees.session.merge', agent.id);
        if (r.ok) message.success(r.detail || t('agent.sandboxMerged'));
        else message.error(r.detail || t('agent.sandboxMergeFailed'));
      } else {
        await api.call('worktrees.session.remove', agent.id);
        message.success(t('agent.sandboxRemoved'));
      }
      await load();
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>{t('agent.sandboxHelp')}</Typography.Paragraph>
      {diffs.length === 0 && <Alert type="info" showIcon message={t('agent.sandboxNone')} />}
      {diffs.map((d) => (
        <div key={d.repo} style={{ marginBottom: 16 }}>
          <Space direction="vertical" size={2} style={{ width: '100%' }}>
            <Typography.Text strong>{d.repo}</Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>{t('agent.sandboxBranch')}{d.branch}</Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>{t('agent.sandboxPath')}{d.worktree}</Typography.Text>
            {d.error ? (
              <Alert type="warning" showIcon message={d.error} />
            ) : (
              <>
                <Space size={8} wrap>
                  <Tag color="green">+{d.additions}</Tag>
                  <Tag color="red">-{d.deletions}</Tag>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>{t('agent.sandboxFiles', { n: d.files.length })}</Typography.Text>
                </Space>
                {d.files.slice(0, 20).map((f) => (
                  <Typography.Text key={f.path} style={{ fontSize: 12 }}>{f.path} <Tag>{f.status}</Tag> +{f.additions} -{f.deletions}</Typography.Text>
                ))}
                {d.files.length > 20 && <Typography.Text type="secondary" style={{ fontSize: 12 }}>…{t('agent.sandboxMore', { n: d.files.length - 20 })}</Typography.Text>}
              </>
            )}
          </Space>
        </div>
      ))}
      {diffs.length > 0 && (
        <Space>
          <Button type="primary" loading={busy} onClick={() => void act('merge')}>{t('agent.sandboxMerge')}</Button>
          <Popconfirm title={t('agent.sandboxRemoveConfirm')} onConfirm={() => void act('remove')}>
            <Button danger loading={busy}>{t('agent.sandboxRemove')}</Button>
          </Popconfirm>
        </Space>
      )}
    </div>
  );
}

function SkillsTab({ agent }: { agent: AgentConfig }) {
  const t = useT();
  const { message } = AntApp.useApp();
  const [list, setList] = useState<SkillSummary[]>([]);
  const [name, setName] = useState('');
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);
  const load = () => void api.call<SkillSummary[]>('agents.skills.list', agent.id).then(setList).catch((e) => message.error(errorText(e)));
  useEffect(load, [agent.id, message]);
  const open = (n: string) => void api.call<SkillFile>('agents.skills.read', agent.id, n).then((f) => { setName(f.name); setContent(f.content); }).catch((e) => message.error(errorText(e)));
  const save = async () => {
    if (!name.trim() || !content.trim()) return message.warning(t('agent.skillRequired'));
    setSaving(true);
    try { await api.call('agents.skills.write', agent.id, name.trim(), content); message.success(t('settings.saved')); load(); } catch (e) { message.error(errorText(e)); } finally { setSaving(false); }
  };
  const del = async (n: string) => { await api.call('agents.skills.delete', agent.id, n).catch((e) => message.error(errorText(e))); if (name === n) { setName(''); setContent(''); } load(); };
  return (
    <div>
      <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>{t('agent.skillsHelp')}</Typography.Paragraph>
      <Space wrap style={{ marginBottom: 12 }}>
        {list.map((s) => <Tag.CheckableTag key={s.name} checked={s.name === name} onChange={() => open(s.name)}>{s.name}</Tag.CheckableTag>)}
        {list.length === 0 && <span className="muted">{t('agent.noSkills')}</span>}
        <Button size="small" onClick={() => { setName(''); setContent('---\ndescription: \n---\n'); }}>{t('agent.newSkill')}</Button>
      </Space>
      <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('agent.skillName')} style={{ marginBottom: 8 }} />
      <Input.TextArea rows={14} value={content} onChange={(e) => setContent(e.target.value)} placeholder={t('agent.skillContent')} />
      <Space style={{ marginTop: 12 }}>
        <Button type="primary" loading={saving} onClick={() => void save()}>{t('agent.saveSkill')}</Button>
        {list.some((s) => s.name === name.trim()) && <Popconfirm title={t('agent.deleteSkill')} onConfirm={() => void del(name.trim())}><Button danger>{t('agent.delete')}</Button></Popconfirm>}
      </Space>
    </div>
  );
}
