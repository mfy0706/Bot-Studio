// 沟通记录：把"助手之间互发的消息"汇总到一页。
// 数据只取 sender 是助手的消息（老板/系统/自动化的不算）；点左侧任意助手会回到聊天。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Empty, Select, Tag } from 'antd';
import { ArrowLeftOutlined, ReloadOutlined } from '@ant-design/icons';
import type { AgentView, TeamMessageView } from '@shared/types';
import { api, errorText } from '../api';
import { useT } from '../i18n';

function fmt(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function TeamLogPage({ agents, onBack }: { agents: AgentView[]; onBack: () => void }) {
  const t = useT();
  const [rows, setRows] = useState<TeamMessageView[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [who, setWho] = useState<string>('all');

  const load = useCallback(async (spin = true) => {
    if (spin) setLoading(true);
    try {
      setRows(await api.call<TeamMessageView[]>('team.messages', 500));
      setErr(null);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      if (spin) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 有新消息/助手变动就刷一下（延迟 400ms，避免连续事件刷太多次）
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = api.onEvent((evt) => {
      if (!['chat-item', 'chat-item-updated', 'agents-changed'].includes(evt.type)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void load(false), 400);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub();
    };
  }, [load]);

  const shown = useMemo(() => (who === 'all' ? rows : rows.filter((r) => r.fromId === who || r.toId === who)), [rows, who]);

  return (
    <section className="main settings-page">
      <div className="chat-head">
        <button className="crumb-back" onClick={onBack}><ArrowLeftOutlined /> {t('team.title')}</button>
        <div className="right">
          <Select
            size="small"
            style={{ width: 180 }}
            value={who}
            onChange={setWho}
            options={[{ value: 'all', label: t('team.filterAll') }, ...agents.map((a) => ({ value: a.id, label: a.name }))]}
          />
          <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>{t('team.refresh')}</Button>
        </div>
      </div>

      <div className="team-log">
        <p className="field-hint">{t('team.hint')}</p>
        {err && <div className="sys-row error">{err}</div>}
        {!err && shown.length === 0 && <Empty description={t('team.empty')} />}
        {shown.map((m) => (
          <div className="team-row" key={m.id}>
            <div className="team-row-head">
              <Tag color="purple">{m.fromName}</Tag>
              <span className="muted">→</span>
              <Tag>{m.toName}</Tag>
              <span className="muted" style={{ marginLeft: 'auto' }}>{fmt(m.at)}</span>
            </div>
            <pre className="team-row-text">{m.text}</pre>
          </div>
        ))}
      </div>
    </section>
  );
}
