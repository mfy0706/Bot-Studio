// 日程：月历视图 + 每次运行的备注（对齐 OpenBot 的 Schedule）。
// 数据来自 routines.calendar：已有运行（含备注）+ 每个任务的下一次计划。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { App as AntApp, Avatar as AntAvatar, Button, Drawer, Input, Modal, Popconfirm, Select, Switch } from 'antd';
import { ArrowLeftOutlined, CheckOutlined, ClockCircleOutlined, DeleteOutlined, PlusOutlined, ReloadOutlined, ThunderboltOutlined } from '@ant-design/icons';
import type { AgentView, Routine, RoutineCalendar, RoutineRun } from '@shared/types';
import { api, errorText } from '../api';
import { useT } from '../i18n';
import { avatarColor } from '../avatarColor';

interface Props {
  agents: AgentView[];
  onBack: () => void;
  /** 还没有助手时，引导去创建（App 负责切到助手页并打开新建） */
  onNeedAgent: () => void;
}

const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const pad = (n: number) => String(n).padStart(2, '0');
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hhmm = (iso: string) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function SchedulePage({ agents, onBack, onNeedAgent }: Props) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [cursor, setCursor] = useState(() => new Date());
  const [data, setData] = useState<RoutineCalendar | null>(null);
  const [editing, setEditing] = useState<Routine | 'new' | null>(null);
  const [newAgentId, setNewAgentId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  const monthStart = useMemo(() => new Date(cursor.getFullYear(), cursor.getMonth(), 1), [cursor]);
  const gridStart = useMemo(() => {
    const d = new Date(monthStart);
    d.setDate(d.getDate() - d.getDay());
    return d;
  }, [monthStart]);
  const cells = useMemo(() => Array.from({ length: 42 }, (_, i) => {
    const d = new Date(gridStart);
    d.setDate(d.getDate() + i);
    return d;
  }), [gridStart]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const from = new Date(gridStart);
      from.setHours(0, 0, 0, 0);
      const to = new Date(gridStart);
      to.setDate(to.getDate() + 41);
      to.setHours(23, 59, 59, 999);
      setData(await api.call<RoutineCalendar>('routines.calendar', from.toISOString(), to.toISOString()));
    } catch (e) {
      message.error(errorText(e));
      setData({ routines: [], runs: [] });
    } finally {
      setLoading(false);
    }
  }, [gridStart, message]);

  useEffect(() => {
    void load();
  }, [load]);

  const byDay = useMemo(() => {
    const m = new Map<string, RoutineRun[]>();
    for (const r of data?.runs ?? []) {
      const k = dayKey(new Date(r.scheduledFor));
      m.set(k, [...(m.get(k) ?? []), r]);
    }
    for (const list of m.values()) list.sort((a, b) => a.scheduledFor.localeCompare(b.scheduledFor));
    return m;
  }, [data]);

  const routineOf = (id: string) => data?.routines.find((r) => r.id === id);
  const agentOf = (id: string) => agents.find((a) => a.id === id);
  const visibleRuns = (data?.runs ?? []).filter((r) => r.status !== 'scheduled');
  const empty = !loading && visibleRuns.length === 0 && (data?.routines ?? []).length === 0;

  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return (
    <section className="main schedule-page">
      <div className="chat-head">
        <button className="crumb-back" onClick={onBack}><ArrowLeftOutlined /> {t('nav.schedule')}</button>
        <span className="sub">{t('schedule.monthLabel', { y: cursor.getFullYear(), m: cursor.getMonth() + 1 })}</span>
        <div className="right">
          <span className="muted">{t('schedule.tz', { tz })}</span>
          <Button size="small" onClick={() => { const d = new Date(cursor); d.setMonth(d.getMonth() - 1); setCursor(d); }}>‹</Button>
          <Button size="small" onClick={() => setCursor(new Date())}>{t('schedule.today')}</Button>
          <Button size="small" onClick={() => { const d = new Date(cursor); d.setMonth(d.getMonth() + 1); setCursor(d); }}>›</Button>
          <Button size="small" icon={<ReloadOutlined />} onClick={() => void load()} />
        </div>
      </div>

      <div className="cal-scroll">
        <div className="cal-head">
          {WEEK.map((w) => <div key={w} className="cal-head-cell">{w}</div>)}
        </div>
        <div className="cal-grid">
          {cells.map((d) => {
            const k = dayKey(d);
            const inMonth = d.getMonth() === cursor.getMonth();
            const runs = byDay.get(k) ?? [];
            return (
              <div key={k} className={`cal-cell ${inMonth ? '' : 'out'} ${k === dayKey(new Date()) ? 'today' : ''}`}>
                <div className="cal-date">{d.getDate()}</div>
                {runs.map((run) => {
                  const r = routineOf(run.routineId);
                  const a = agentOf(run.agentId);
                  return (
                    <button
                      key={run.id}
                      className={`cal-run ${run.status}`}
                      onClick={() => r && setEditing(r)}
                      title={run.summary || run.error || ''}
                    >
                      <div className="cal-run-head">
                        <span className="cal-run-time">
                          {run.status === 'succeeded' ? <CheckOutlined /> : run.status === 'scheduled' ? <ClockCircleOutlined /> : <ThunderboltOutlined />}
                          {hhmm(run.scheduledFor)}
                        </span>
                        {a && <AntAvatar size={16} style={{ background: avatarColor(a.id), fontSize: 9 }}>{a.name.slice(0, 1)}</AntAvatar>}
                      </div>
                      <div className="cal-run-name">{r?.name ?? t('schedule.task')}</div>
                      {run.summary && <div className="cal-run-note">{run.summary}</div>}
                      {run.error && <div className="cal-run-err">{run.error}</div>}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>

        {empty && (
          <div className="cal-empty">
            <h2>{t('schedule.heroTitle')}</h2>
            <p className="hero-sub">{t('schedule.heroSub')}</p>
            <p className="muted">{t('schedule.heroNote')}</p>
            <Button
              type="primary"
              size="large"
              className="cal-create-btn"
              icon={<PlusOutlined />}
              onClick={() => {
                if (agents.length === 0) {
                  message.warning(t('schedule.needAgentFirst'));
                  onNeedAgent();
                  return;
                }
                setPickerOpen(true);
              }}
            >
              {t('schedule.create')}
            </Button>
          </div>
        )}
      </div>

      <Modal open={pickerOpen} onCancel={() => setPickerOpen(false)} footer={null} title={t('schedule.chooseAgent')} width={420} destroyOnHidden>
        <div className="agent-picker">
          {agents.map((a) => (
            <button
              key={a.id}
              className="agent-pick-row"
              onClick={() => {
                setNewAgentId(a.id);
                setEditing('new');
                setPickerOpen(false);
              }}
            >
              <AntAvatar size={26} style={{ background: avatarColor(a.id), fontSize: 12 }}>{a.name.slice(0, 1)}</AntAvatar>
              <span className="ap-name">{a.name}</span>
              <span className="ap-title">{a.title || ''}</span>
            </button>
          ))}
        </div>
      </Modal>

      <RoutineEditor
        open={editing !== null}
        routine={editing === 'new' ? null : editing}
        agentId={editing === 'new' ? newAgentId : null}
        agents={agents}
        onClose={() => { setEditing(null); setNewAgentId(null); }}
        onSaved={() => { setEditing(null); setNewAgentId(null); void load(); }}
      />
    </section>
  );
}

function RoutineEditor(props: {
  open: boolean;
  routine: Routine | null;
  agentId: string | null;
  agents: AgentView[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [freq, setFreq] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [time, setTime] = useState('09:00');
  const [agentId, setAgentId] = useState<string>('');
  const [tab, setTab] = useState<'plan' | 'webhook'>('plan');
  const [isolated, setIsolated] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    const r = props.routine;
    setName(r?.name ?? '');
    setPrompt(r?.prompt ?? '');
    setEnabled(r?.enabled ?? true);
    setAgentId(r?.agentId ?? props.agentId ?? props.agents[0]?.id ?? '');
    const parsed = r ? parseCron(r.cron) : { freq: 'daily' as const, time: '09:00' };
    setFreq(parsed.freq);
    setTime(parsed.time);
    setIsolated(r?.isolated === true);
    setTab('plan');
  }, [props.open, props.routine, props.agentId, props.agents]);

  const save = async () => {
    if (!agentId) return message.warning(t('schedule.needAgent'));
    if (!name.trim()) return message.warning(t('schedule.needName'));
    if (!prompt.trim()) return message.warning(t('schedule.needPrompt'));
    setSaving(true);
    try {
      await api.call('routines.save', {
        id: props.routine?.id,
        agentId,
        name: name.trim(),
        prompt: prompt.trim(),
        cron: buildCron(freq, time),
        enabled,
        isolated,
      });
      message.success(t('schedule.saved'));
      props.onSaved();
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!props.routine) return;
    try {
      await api.call('routines.delete', props.routine.id);
      message.success(t('schedule.deleted'));
      props.onSaved();
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const testRun = async () => {
    if (!props.routine) return;
    try {
      await api.call('routines.runNow', props.routine.id);
      message.success(t('schedule.testSent'));
    } catch (e) {
      message.error(errorText(e));
    }
  };

  return (
    <Drawer open={props.open} onClose={props.onClose} width={420} title={t('schedule.taskSettings')}>
      <div className="cs-row" style={{ paddingTop: 0 }}>
        <span className="cs-row-label">{enabled ? t('schedule.enabledOn') : t('schedule.enabledOff')}</span>
        <Switch size="small" checked={enabled} onChange={setEnabled} />
      </div>
      <div className="schedule-actions">
        <Popconfirm title={t('schedule.deleteConfirm')} onConfirm={() => void remove()} disabled={!props.routine}>
          <Button danger size="small" icon={<DeleteOutlined />} disabled={!props.routine}>{t('wf.delete')}</Button>
        </Popconfirm>
        <Button size="small" onClick={() => void testRun()} disabled={!props.routine}>{t('schedule.testRun')}</Button>
      </div>

      <label className="field-label" style={{ marginTop: 14 }}>{t('schedule.name')}</label>
      <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('schedule.namePlaceholder')} />

      <label className="field-label" style={{ marginTop: 12 }}>{t('schedule.agent')}</label>
      <Select
        value={agentId}
        onChange={setAgentId}
        style={{ width: '100%' }}
        options={props.agents.map((a) => ({ value: a.id, label: a.name }))}
      />

      <label className="field-label" style={{ marginTop: 12 }}>{t('schedule.when')}</label>
      <div className="schedule-tabs">
        <button className={tab === 'plan' ? 'on' : ''} onClick={() => setTab('plan')}>{t('schedule.plan')}</button>
        <button className={tab === 'webhook' ? 'on' : ''} disabled title={t('schedule.webhookWip')}>{t('schedule.webhook')}</button>
      </div>
      <div className="schedule-plan">
        <Select value={freq} onChange={(v) => setFreq(v as typeof freq)} style={{ width: 110 }} options={[
          { value: 'daily', label: t('schedule.daily') },
          { value: 'weekly', label: t('schedule.weekly') },
          { value: 'monthly', label: t('schedule.monthly') },
        ]} />
        <span className="muted">{t('schedule.at')}</span>
        <Input type="time" value={time} onChange={(e) => setTime(e.target.value || '09:00')} style={{ width: 120 }} />
      </div>

      <label className="field-label" style={{ marginTop: 12 }}>{t('schedule.instruction')}</label>
      <Input.TextArea value={prompt} onChange={(e) => setPrompt(e.target.value)} autoSize={{ minRows: 6, maxRows: 12 }} placeholder={t('schedule.instructionPlaceholder')} />
      <p className="field-hint">{t('schedule.quietHint')}</p>

      <label className="field-label" style={{ marginTop: 14 }}>{t('schedule.quota')}</label>
      <Select value="wait" style={{ width: '100%' }} options={[{ value: 'wait', label: t('schedule.quotaWait') }]} disabled />
      <label className="field-label" style={{ marginTop: 12 }}>{t('schedule.offline')}</label>
      <Select value="skip" style={{ width: '100%' }} options={[{ value: 'skip', label: t('schedule.offlineSkip') }]} disabled />
      <p className="field-hint">{t('schedule.policyHint')}</p>

      <div className="cs-row" style={{ marginTop: 12 }}>
        <span className="cs-row-label">{t('schedule.isolated')}</span>
        <Switch size="small" checked={isolated} onChange={setIsolated} />
      </div>
      <p className="field-hint">{t('schedule.isolatedHint')}</p>

      <div className="schedule-foot">
        <Button onClick={props.onClose}>{t('channel.cancel')}</Button>
        <Button type="primary" loading={saving} onClick={() => void save()}>{t('wf.save')}</Button>
      </div>
    </Drawer>
  );
}

function buildCron(freq: 'daily' | 'weekly' | 'monthly', time: string): string {
  const [h, m] = time.split(':').map((x) => Number(x) || 0);
  if (freq === 'weekly') return `${m} ${h} * * 1`;
  if (freq === 'monthly') return `${m} ${h} 1 * *`;
  return `${m} ${h} * * *`;
}

function parseCron(cron: string): { freq: 'daily' | 'weekly' | 'monthly'; time: string } {
  const p = cron.trim().split(/\s+/);
  if (p.length >= 5) {
    const [m, h, dom, , dow] = p;
    const time = `${pad(Number(h) || 0)}:${pad(Number(m) || 0)}`;
    if (dow !== '*' && dow !== '?') return { freq: 'weekly', time };
    if (dom !== '*' && dom !== '?') return { freq: 'monthly', time };
    return { freq: 'daily', time };
  }
  return { freq: 'daily', time: '09:00' };
}