import { useEffect, useState } from 'react';
import { Button, Empty, List, Popconfirm, Switch, Tag, Typography } from 'antd';
import type { Delivery } from '@shared/types';
import { api, errorText } from '../api';
import { statusLabel, statusColor, useT } from '../i18n';

/** 队列：自己拉数据、自己订阅事件；可取消排队中的、暂停/恢复整个队列。 */
export function QueuePanel({ agentId, paused, onPause }: { agentId: string | null; paused: boolean; onPause: (v: boolean) => void }) {
  const t = useT();
  const [deliveries, setDeliveries] = useState<(Delivery & { message?: string })[]>([]);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!agentId) return;
    let alive = true;
    const load = async () => {
      try {
        const d = await api.call<(Delivery & { message?: string })[]>('queue.list', agentId);
        if (!alive) return;
        setDeliveries(d);
        setErr(null);
      } catch (e) {
        if (alive) setErr(errorText(e));
      }
    };
    void load();
    const off = api.onEvent((evt) => {
      if (evt.type === 'deliveries-changed' && evt.agentId === agentId) setDeliveries(evt.deliveries as (Delivery & { message?: string })[]);
    });
    return () => {
      alive = false;
      off();
    };
  }, [agentId]);

  if (!agentId) return <Empty description={t('queue.pick')} />;
  if (err) return <div className="sys-row error">{err}</div>;

  return (
    <div className="queue">
      <div className="queue-help">
        <div>{t('queue.about')}</div>
        <div className="queue-help-points">
          <span><b>{t('queue.pauseLabel')}</b>{t('queue.pauseWhere')}</span>
          <span><b>{t('queue.cancelLabel')}</b>{t('queue.cancelWhere')}</span>
        </div>
      </div>
      <div className={`queue-head ${paused ? 'paused' : ''}`}>
        <Switch size="small" checked={paused} onChange={(v) => onPause(v)} />
        <span style={{ marginLeft: 8 }}>{t('queue.pause')}</span>
        {paused && <span className="queue-paused-tag">{t('queue.pausedTag')}</span>}
      </div>
      <List
        dataSource={deliveries}
        locale={{ emptyText: t('queue.empty') }}
        renderItem={(d) => (
          <List.Item>
            <div className="queue-item">
              <Tag color={statusColor(d.status)}>{statusLabel(d.status)}</Tag>
              <Typography.Text ellipsis className="queue-text">{d.message ?? ''}</Typography.Text>
              {d.status === 'queued' && (
                <Popconfirm key="c" title={t('queue.cancel')} onConfirm={() => void api.call('queue.cancel', agentId, d.id).catch((e) => errorText(e))}>
                  <Button size="small" danger className="queue-cancel">{t('queue.cancelBtn')}</Button>
                </Popconfirm>
              )}
              {d.error && <div className="muted">{d.error}</div>}
            </div>
          </List.Item>
        )}
      />
    </div>
  );
}
