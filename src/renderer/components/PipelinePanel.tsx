import { useState } from 'react';
import { App as AntApp, Alert, Button, Card, Descriptions, Empty, Input, Space, Steps, Tag, Typography } from 'antd';
import { PlayCircleOutlined, ReloadOutlined, StopOutlined, CheckCircleOutlined } from '@ant-design/icons';
import type { PipelineView } from '@shared/types';
import { api, errorText } from '../api';
import { statusColor, statusLabel } from '../i18n';

interface Props {
  view: PipelineView | null;
  refresh: () => Promise<void>;
}

export function PipelinePanel({ view, refresh }: Props) {
  const { message } = AntApp.useApp();
  const [goal, setGoal] = useState('');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [tools, setTools] = useState<Record<string, unknown> | null>(null);
  const [drillId, setDrillId] = useState('');
  const [drill, setDrill] = useState<unknown>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  const start = () => run(async () => {
    if (!goal.trim()) throw new Error('先用一句话写下你想做的游戏');
    await api.call('pipeline.start', goal.trim());
    setGoal('');
  });
  const cont = (decision: 'yes' | 'no') => run(async () => {
    await api.call('pipeline.continue', { answer, decision });
    setAnswer('');
  });

  if (!view) return <Empty description="加载中…" />;

  const p = view.pending;

  return (
    <div className="pipeline">
      {view.error && <Alert type="error" showIcon message={view.error} style={{ marginBottom: 16 }} />}
      <Card size="small" title="你的想法" className="pipe-card">
        <Space.Compact style={{ width: '100%' }}>
          <Input value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="例如：做一个能上线的小游戏，休闲类，微信小游戏优先" onPressEnter={() => void start()} />
          <Button type="primary" icon={<PlayCircleOutlined />} loading={busy} onClick={() => void start()} disabled={Boolean(view.goal) && view.outcome === 'in-progress'}>开始</Button>
        </Space.Compact>
        {view.goal && <Typography.Paragraph style={{ marginTop: 8 }}>当前：<b>{view.goal}</b>　<Tag color={statusColor(view.outcome)}>{statusLabel(view.outcome)}</Tag></Typography.Paragraph>}
      </Card>

      {p && (
        <Alert
          type={p.kind === 'gate' ? 'error' : p.kind === 'waiver' ? 'warning' : 'info'}
          showIcon
          className="pipe-card"
          message={`流水线停在「${p.stageName}」`}
          description={
            <div>
              <div style={{ whiteSpace: 'pre-wrap' }}>{p.ask}</div>
              {p.blocking && (
                <ul className="muted">
                  {p.blocking.map((b) => <li key={b.name}><b>{b.name}</b>：{b.reason}</li>)}
                </ul>
              )}
              {p.kind === 'answer' && p.questions && (
                <div className="intake">
                  {p.questions.map((q) => (
                    <div key={q.key} className="question">
                      <div className="q-text">{q.question} <span className="muted">（推荐：{q.recommended}）</span></div>
                    </div>
                  ))}
                  <Input.TextArea value={answer} onChange={(e) => setAnswer(e.target.value)} rows={3} placeholder={'按「平台=微信优先；变现=广告」的格式回答，没写的用推荐值'} />
                </div>
              )}
              <Space style={{ marginTop: 12 }}>
                <Button danger icon={<StopOutlined />} loading={busy} onClick={() => void cont('no')}>{p.kind === 'approval' ? '否决' : '终止'}</Button>
                {p.kind === 'answer' && <Button type="primary" icon={<CheckCircleOutlined />} loading={busy} onClick={() => void cont('yes')}>确认立项，开工</Button>}
                {p.kind === 'approval' && <Button type="primary" icon={<CheckCircleOutlined />} loading={busy} onClick={() => void cont('yes')}>批准</Button>}
                {p.kind === 'waiver' && <Button type="primary" icon={<CheckCircleOutlined />} loading={busy} onClick={() => void cont('yes')}>知情放行</Button>}
                {p.kind === 'gate' && <Button type="primary" icon={<ReloadOutlined />} loading={busy} onClick={() => void cont('yes')}>已修复，重跑本阶段</Button>}
              </Space>
            </div>
          }
        />
      )}

      <Card size="small" title="阶段" className="pipe-card">
        <Steps direction="vertical" size="small" items={view.stages.map((s) => ({
          title: <span>{s.name} <Tag color={statusColor(s.status)}>{statusLabel(s.status)}</Tag>{s.entryId && <a className="muted" onClick={() => { setDrillId(s.entryId!); void run(async () => setDrill(await api.call('pipeline.drill', s.entryId))); }}>证据</a>}</span>,
          status: s.status === 'passed' || s.status === 'passed-with-waiver' ? 'finish' : s.status === 'unverified' || s.status === 'failed' ? 'error' : s.status === 'pending' ? 'wait' : 'process',
        }))} />
      </Card>

      <Card size="small" title="工具接入状态" className="pipe-card" extra={<Button size="small" onClick={() => void run(async () => setTools(await api.call('pipeline.tools')))}>刷新</Button>}>
        {tools ? <pre className="json-pre">{JSON.stringify(tools, null, 2)}</pre> : <span className="muted">点「刷新」探测</span>}
      </Card>

      {drill !== null && (
        <Card size="small" title={`原始证据 · ${drillId}`} className="pipe-card">
          <pre className="json-pre">{JSON.stringify(drill, null, 2)}</pre>
        </Card>
      )}

      <Card size="small" title="说明" className="pipe-card">
        <Descriptions column={1} size="small">
          <Descriptions.Item label="OhMyGame">{view.ohmygame || '未探测'}</Descriptions.Item>
          <Descriptions.Item label="已知情放行">{view.waivers.length ? view.waivers.join('，') : '无'}</Descriptions.Item>
          <Descriptions.Item label="规则">通过 = 闸门真跑过；放行 = 你知情后放行，不是验证通过。发布必须你当次批准。</Descriptions.Item>
        </Descriptions>
      </Card>
    </div>
  );
}
