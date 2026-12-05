// 用量整页：所有助手的 token 用量 + 每条内置接口还剩多少。
// 数字都来自本机记录（usage_events）；官方余额查得到就显示「官方」，查不到就明确写「按你填的额度推算」。
import { useEffect, useMemo, useState } from 'react';
import { App as AntApp, Button, Empty, InputNumber, Spin, Tag } from 'antd';
import { BarChartOutlined, LeftOutlined, ReloadOutlined } from '@ant-design/icons';
import type { AgentView, ModelQuotaView, ProviderId, UsageOverview } from '@shared/types';
import { providerMeta } from '@shared/providers';
import { api, errorText } from '../api';
import { useT } from '../i18n';

interface Props {
  agents: AgentView[];
  onBack: () => void;
}

const fmt = (n: number): string => Math.round(n).toLocaleString('zh-CN');

const providerName = (id: string): string => providerMeta(id as ProviderId)?.name ?? id;

export function UsagePage({ agents, onBack }: Props) {
  const t = useT();
  const { message } = AntApp.useApp();
  const [data, setData] = useState<UsageOverview | null>(null);
  const [quotas, setQuotas] = useState<ModelQuotaView[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [drafts, setDrafts] = useState<Record<string, number | null>>({});
  const [saving, setSaving] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const [o, q] = await Promise.all([
        api.call<UsageOverview>('usage.overview', 14),
        api.call<ModelQuotaView[]>('usage.balance'),
      ]);
      setData(o);
      setQuotas(q);
      setDrafts((prev) => {
        const next = { ...prev };
        for (const item of q) if (next[item.profileId] === undefined) next[item.profileId] = item.limitTokens ?? null;
        return next;
      });
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const nameOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of agents) m.set(a.id, a.name);
    return m;
  }, [agents]);

  const maxDay = Math.max(1, ...(data?.byDay ?? []).map((d) => d.inputTokens + d.outputTokens));
  const maxAgent = Math.max(1, ...(data?.byAgent ?? []).map((a) => a.inputTokens + a.outputTokens));
  const maxModel = Math.max(1, ...(data?.byModel ?? []).map((m) => m.inputTokens + m.outputTokens));

  const saveQuota = async (profileId: string) => {
    setSaving(profileId);
    try {
      const next = await api.call<ModelQuotaView[]>('usage.quota.set', profileId, drafts[profileId] ?? 0);
      setQuotas(next);
      message.success(t('usage.quotaSaved'));
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setSaving(null);
    }
  };

  return (
    <section className="main usage-page">
      <div className="chat-head">
        <button className="icon-btn" onClick={onBack} aria-label="back"><LeftOutlined /></button>
        <BarChartOutlined />
        <span className="name">{t('usage.pageTitle')}</span>
        <span className="sub">{t('usage.pageSub')}</span>
        <span className="spacer" />
        <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>{t('usage.refresh')}</Button>
      </div>

      <div className="usage-body">
        {loading && !data ? (
          <div className="usage-loading"><Spin /></div>
        ) : !data ? (
          <Empty description={t('usage.empty')} />
        ) : (
          <>
            <div className="usage-cards">
              {[
                { label: t('usage.total'), value: fmt(data.total.inputTokens + data.total.outputTokens), sub: `${t('usage.turns')} ${fmt(data.total.turns)}` },
                { label: t('usage.today'), value: fmt(data.today.inputTokens + data.today.outputTokens), sub: `${t('usage.turns')} ${fmt(data.today.turns)}` },
                { label: t('usage.month'), value: fmt(data.month.inputTokens + data.month.outputTokens), sub: `${t('usage.turns')} ${fmt(data.month.turns)}` },
                { label: t('usage.inputOutput'), value: `${fmt(data.total.inputTokens)} / ${fmt(data.total.outputTokens)}`, sub: t('usage.inputOutputSub') },
              ].map((c) => (
                <div key={c.label} className="usage-card">
                  <div className="usage-card-label">{c.label}</div>
                  <div className="usage-card-value">{c.value}</div>
                  <div className="usage-card-sub">{c.sub}</div>
                </div>
              ))}
            </div>

            <div className="usage-section">
              <div className="usage-section-head">
                <span>{t('usage.modelsTitle')}</span>
                <span className="muted">{t('usage.modelsHint')}</span>
              </div>
              {quotas === null || quotas.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('usage.noProfile')} />
              ) : (
                <div className="usage-quota-list">
                  {quotas.map((q) => {
                    const remaining = q.limitTokens ? Math.max(0, q.limitTokens - q.usedTokens) : undefined;
                    const pct = q.limitTokens ? Math.min(100, Math.round((q.usedTokens / q.limitTokens) * 100)) : 0;
                    return (
                      <div key={q.profileId} className="usage-quota">
                        <div className="usage-quota-head">
                          <span className="usage-quota-name">{q.name}</span>
                          <Tag color={q.kind === 'official' ? 'green' : q.kind === 'manual' ? 'blue' : 'default'}>
                            {q.kind === 'official' ? t('usage.official') : q.kind === 'manual' ? t('usage.manual') : t('usage.unknown')}
                          </Tag>
                          <span className="muted">{q.model || '-'}</span>
                        </div>
                        <div className="usage-quota-rows">
                          <div className="usage-quota-row">
                            <span>{t('usage.usedTokens')}</span>
                            <b>{fmt(q.usedTokens)}</b>
                          </div>
                          {q.kind === 'official' && (
                            <div className="usage-quota-row">
                              <span>{t('usage.officialBalance')}</span>
                              <b>{q.balance !== undefined ? `${q.balance} ${q.currency ?? ''}` : '-'}</b>
                            </div>
                          )}
                          {q.limitTokens !== undefined && (
                            <>
                              <div className="usage-quota-row">
                                <span>{t('usage.remaining')}</span>
                                <b>{fmt(remaining ?? 0)}</b>
                              </div>
                              <div className="usage-quota-row">
                                <span>{t('usage.limit')}</span>
                                <span className="muted">{fmt(q.limitTokens)} · {pct}%</span>
                              </div>
                              <div className="usage-bar"><i style={{ width: `${pct}%` }} /></div>
                            </>
                          )}
                        </div>
                        {q.note && <div className="usage-note">{q.note}</div>}
                        {q.error && <div className="usage-note err">{q.error}</div>}
                        <div className="usage-quota-edit">
                          <span className="muted">{t('usage.limitPh')}</span>
                          <InputNumber
                            size="small"
                            min={0}
                            step={100000}
                            value={drafts[q.profileId] ?? null}
                            onChange={(v) => setDrafts((prev) => ({ ...prev, [q.profileId]: typeof v === 'number' ? v : null }))}
                            style={{ width: 180 }}
                          />
                          <Button size="small" loading={saving === q.profileId} onClick={() => void saveQuota(q.profileId)}>{t('usage.save')}</Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="usage-section">
              <div className="usage-section-head">
                <span>{t('usage.agentsTitle')}</span>
                <span className="muted">{t('usage.agentsHint')}</span>
              </div>
              {data.byAgent.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('usage.noData')} />
              ) : (
                <div className="usage-list">
                  {data.byAgent.map((a) => {
                    const total = a.inputTokens + a.outputTokens;
                    return (
                      <div key={a.agentId} className="usage-row">
                        <div className="usage-row-main">
                          <span className="usage-row-name">{nameOf.get(a.agentId) ?? a.agentName}</span>
                          <span className="muted">{providerName(a.provider)}{a.model ? ` · ${a.model}` : ''}</span>
                          <span className="usage-row-num">{fmt(total)}</span>
                        </div>
                        <div className="usage-bar"><i style={{ width: `${Math.round((total / maxAgent) * 100)}%` }} /></div>
                        <div className="usage-row-sub muted">
                          {t('usage.inOut', { input: fmt(a.inputTokens), output: fmt(a.outputTokens), turns: fmt(a.turns) })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="usage-section">
              <div className="usage-section-head"><span>{t('usage.byModelTitle')}</span></div>
              {data.byModel.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('usage.noData')} />
              ) : (
                <div className="usage-list">
                  {data.byModel.map((m) => {
                    const total = m.inputTokens + m.outputTokens;
                    return (
                      <div key={`${m.provider}:${m.model}`} className="usage-row">
                        <div className="usage-row-main">
                          <span className="usage-row-name">{m.model}</span>
                          <span className="muted">{providerName(m.provider)}</span>
                          <span className="usage-row-num">{fmt(total)}</span>
                        </div>
                        <div className="usage-bar"><i style={{ width: `${Math.round((total / maxModel) * 100)}%` }} /></div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="usage-section">
              <div className="usage-section-head"><span>{t('usage.byDayTitle')}</span></div>
              {data.byDay.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('usage.noData')} />
              ) : (
                <div className="usage-days">
                  {data.byDay.map((d) => {
                    const total = d.inputTokens + d.outputTokens;
                    return (
                      <div key={d.day} className="usage-day" title={`${d.day} · ${fmt(total)} tokens`}>
                        <div className="usage-day-track">
                          <i style={{ height: `${Math.max(2, Math.round((total / maxDay) * 100))}%` }} />
                        </div>
                        <div className="usage-day-label">{d.day.slice(5)}</div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <p className="usage-footnote muted">{t('usage.footnote', { providers: data.reportingProviders.map(providerName).join('、') })}</p>
          </>
        )}
      </div>
    </section>
  );
}
