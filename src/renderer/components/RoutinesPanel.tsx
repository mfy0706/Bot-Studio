import { useState } from 'react';
import { App as AntApp, Button, Form, Input, List, Popconfirm, Space, Switch, Tag, Typography } from 'antd';
import { PlayCircleOutlined, PlusOutlined } from '@ant-design/icons';
import type { Routine } from '@shared/types';
import { api, errorText } from '../api';
import { useT } from '../i18n';

interface Props {
  agentId: string | null;
  routines: Routine[];
}

/** 定时任务：到点给这个队友发一条消息。列表来自事件；新建/编辑走表单。 */
export function RoutinesPanel({ agentId, routines }: Props) {
  const t = useT();
  const { message } = AntApp.useApp();
  const [editing, setEditing] = useState<Partial<Routine> | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<{ name: string; prompt: string; cron: string; enabled: boolean }>();

  const openNew = () => {
    form.setFieldsValue({ name: '', prompt: '', cron: '0 9 * * *', enabled: true });
    setEditing({});
  };
  const openEdit = (r: Routine) => {
    form.setFieldsValue({ name: r.name, prompt: r.prompt, cron: r.cron, enabled: r.enabled });
    setEditing(r);
  };
  const save = async () => {
    if (!agentId) return;
    const v = await form.validateFields();
    setSaving(true);
    try {
      await api.call('routines.save', { id: editing?.id, agentId, ...v });
      setEditing(null);
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  const fmt = (iso?: string) => (iso ? new Date(iso).toLocaleString(getLocaleSafe()) : t('routines.never'));

  return (
    <div className="routines">
      {editing !== null && (
        <div className="routine-form">
          <Typography.Title level={5}>{editing.id ? t('routines.save') : t('routines.add')}</Typography.Title>
          <Form form={form} layout="vertical" requiredMark={false}>
            <Form.Item name="name" label={t('routines.name')}><Input maxLength={60} /></Form.Item>
            <Form.Item name="prompt" label={t('routines.prompt')} rules={[{ required: true, message: t('routines.required') }]}><Input.TextArea rows={4} /></Form.Item>
            <Form.Item name="cron" label={t('routines.cron')} extra={t('routines.cronHelp')} rules={[{ required: true, message: t('routines.required') }]}><Input /></Form.Item>
            <Form.Item name="enabled" label={t('routines.enabled')} valuePropName="checked"><Switch /></Form.Item>
            <Space>
              <Button onClick={() => setEditing(null)}>✕</Button>
              <Button type="primary" loading={saving} onClick={() => void save()}>{t('routines.save')}</Button>
            </Space>
          </Form>
        </div>
      )}
      <Button block type="dashed" icon={<PlusOutlined />} onClick={openNew} style={{ marginBottom: 12 }}>{t('routines.add')}</Button>
      <List
        dataSource={routines}
        locale={{ emptyText: t('routines.empty') }}
        renderItem={(r) => (
          <List.Item
            actions={[
              <Button key="run" size="small" type="text" icon={<PlayCircleOutlined />} onClick={() => void api.call('routines.runNow', r.id).catch((e) => message.error(errorText(e)))}>{t('routines.runNow')}</Button>,
              <Popconfirm key="del" title={t('routines.delete')} onConfirm={() => void api.call('routines.delete', r.id).catch((e) => message.error(errorText(e)))}><Button size="small" type="text" danger>✕</Button></Popconfirm>,
            ]}
          >
            <div className="routine-item" onClick={() => openEdit(r)}>
              <div><b>{r.name}</b> {r.enabled ? <Tag color="processing">{r.cron}</Tag> : <Tag>off</Tag>} {r.lastStatus === 'failed' ? <Tag color="error">{t('routines.failed')}：{r.lastError}</Tag> : null}</div>
              <div className="muted" style={{ whiteSpace: 'pre-wrap' }}>{r.prompt}</div>
              <div className="muted">{t('routines.lastRun')}：{r.lastRunAt ? `${fmt(r.lastRunAt)}（${r.lastStatus === 'failed' ? t('routines.failed') : t('routines.queued')}）` : t('routines.never')}　{t('routines.nextRun')}：{fmt(r.nextRunAt)}</div>
            </div>
          </List.Item>
        )}
      />
    </div>
  );
}

function getLocaleSafe() {
  return navigator.language || undefined;
}
