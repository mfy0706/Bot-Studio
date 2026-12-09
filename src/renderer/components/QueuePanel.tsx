import { useEffect, useState } from 'react';
import { Button, Empty, List, Popconfirm, Switch, Tag, Tooltip, Typography } from 'antd';
import { ArrowUpOutlined, DownOutlined, RightOutlined, VerticalAlignTopOutlined } from '@ant-design/icons';
import type { Assignment, Delivery } from '@shared/types';
import { api, errorText } from '../api';
import { statusLabel, statusColor, useT } from '../i18n';

const ACTIVE: string[] = ['starting', 'running'];
const OPEN_ASG: string[] = ['todo', 'doing', 'selfcheck', 'review'];

/** 队列：自己拉数据、自己订阅事件；可取消排队中的、暂停/恢复整个队列。
 *  分三组显示——正在跑 / 待办 / 历史，避免历史流水把真正要做的事压到最下面。
 *  最上面先列"派给它的活"：主助手派了什么、到哪一步了（状态由系统推进，不是模型自己填的）。 */
export function QueuePanel({ agentId, paused, onPause }: { agentId: string | null; paused: boolean; onPause: (v: boolean) => void }) {
  const t = useT();
  const [deliveries, setDeliveries] = useState<(Delivery & { message?: string })[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    if (!agentId) return;
    let alive = true;
    const load = async () => {
      try {
        const [d, a] = await Promise.all([
          api.call<(Delivery & { message?: string })[]>('queue.list', agentId),
          api.call<Assignment[]>('assignments.list', [agentId]),
        ]);
        if (!alive) return;
        setDeliveries(d);
        setAssignments(a);
        setErr(null);
      } catch (e) {
        if (alive) setErr(errorText(e));
      }
    };
    void load();
    const off = api.onEvent((evt) => {
      if (evt.type === 'deliveries-changed' && evt.agentId === agentId) {
        setDeliveries(evt.deliveries as (Delivery & { message?: string })[]);
        // 派活状态跟着投递走，投递变了就顺手刷一次
        void api.call<Assignment[]>('assignments.list', [agentId]).then(setAssignments).catch(() => {});
      }
    });
    return () => {
      alive = false;
      off();
    };
  }, [agentId]);

  if (!agentId) return <Empty description={t('queue.pick')} />;
  if (err) return <div className="sys-row error">{err}</div>;

  const queuedIds = () => deliveries.filter((d) => d.status === 'queued').map((d) => d.id);
  const toTop = async (id: string) => {
    const q = queuedIds();
    await api.call('queue.reorder', agentId, [id, ...q.filter((x) => x !== id)]).catch((e) => errorText(e));
  };
  const moveUp = async (id: string) => {
    const q = queuedIds();
    const i = q.indexOf(id);
    if (i <= 0) return;
    [q[i - 1], q[i]] = [q[i], q[i - 1]];
    await api.call('queue.reorder', agentId, q).catch((e) => errorText(e));
  };

  const running = deliveries.filter((d) => ACTIVE.includes(d.status));
  const queued = deliveries.filter((d) => d.status === 'queued');
  const history = deliveries.filter((d) => !ACTIVE.includes(d.status) && d.status !== 'queued');
  const openAsg = assignments.filter((a) => OPEN_ASG.includes(a.status));

  const item = (d: Delivery & { message?: string }) => (
    <List.Item>
      <div className="queue-item">
        <Tag color={statusColor(d.status)}>{statusLabel(d.status)}</Tag>
        <Typography.Text ellipsis className="queue-text">{d.message ?? ''}</Typography.Text>
        {d.status === 'queued' && (
          <>
            <Tooltip title={t('queue.top')}>
              <Button size="small" type="text" icon={<VerticalAlignTopOutlined />} className="queue-jump" onClick={() => void toTop(d.id)} />
            </Tooltip>
            <Tooltip title={t('queue.up')}>
              <Button size="small" type="text" icon={<ArrowUpOutlined />} className="queue-jump" onClick={() => void moveUp(d.id)} />
            </Tooltip>
            <Popconfirm key="c" title={t('queue.cancel')} onConfirm={() => void api.call('queue.cancel', agentId, d.id).catch((e) => errorText(e))}>
              <Button size="small" danger className="queue-cancel">{t('queue.cancelBtn')}</Button>
            </Popconfirm>
          </>
        )}
        {d.error && <div className="muted">{d.error}</div>}
      </div>
    </List.Item>
  );

  const group = (title: string, rows: typeof deliveries) => rows.length > 0 && (
    <div className="queue-group">
      <div className="queue-group-head">{title}<span className="queue-group-n">{rows.length}</span></div>
      <List dataSource={rows} renderItem={item} />
    </div>
  );

  return (
    <div className="queue">
      <div className="queue-help">
        <div>{t('queue.about')}</div>
        <div className="queue-help-points">
          <span><b>{t('queue.pauseLabel')}</b>{t('queue.pauseWhere')}</span>
          <span><b>{t('queue.cancelLabel')}</b>{t('queue.cancelWhere')}</span>
          <span><b>{t('queue.jumpLabel')}</b>{t('queue.jumpWhere')}</span>
        </div>
      </div>
      <div className={`queue-head ${paused ? 'paused' : ''}`}>
        <Switch size="small" checked={paused} onChange={(v) => onPause(v)} />
        <span style={{ marginLeft: 8 }}>{t('queue.pause')}</span>
        {paused && <span className="queue-paused-tag">{t('queue.pausedTag')}</span>}
      </div>
      {running.length === 0 && queued.length === 0 && openAsg.length === 0 && <div className="queue-idle">{t('queue.idleHint')}</div>}
      {openAsg.length > 0 && (
        <div className="queue-group">
          <div className="queue-group-head">{t('queue.assignments')}<span className="queue-group-n">{openAsg.length}</span></div>
          <List
            dataSource={openAsg}
            renderItem={(a) => (
              <List.Item>
                <div className="queue-item">
                  <Tag color={statusColor(a.status)}>{statusLabel(a.status)}</Tag>
                  <Typography.Text ellipsis className="queue-text">{a.title}</Typography.Text>
                  {a.note && <div className="muted queue-sub">{a.note}</div>}
                </div>
              </List.Item>
            )}
          />
        </div>
      )}
      {group(t('queue.runningGroup'), running)}
      {group(t('queue.queuedGroup'), queued)}
      {history.length > 0 && (
        <div className="queue-group">
          <button className="queue-group-head queue-group-toggle" onClick={() => setShowHistory((v) => !v)}>
            {showHistory ? <DownOutlined /> : <RightOutlined />}
            {t('queue.historyGroup')}
            <span className="queue-group-n">{history.length}</span>
          </button>
          {showHistory && <List dataSource={history} renderItem={item} />}
        </div>
      )}
    </div>
  );
}
