import { useEffect, useState } from 'react';
import { App as AntApp, Alert, Button, Form, Input, InputNumber, Modal, Select, Space, Spin, Switch, Tabs, Tag, Typography } from 'antd';
import type { Settings } from '@shared/types';
import { SELECTABLE_PROVIDERS } from '@shared/labels';
import { providerLabel, setLocale, useT } from '../i18n';
import { api, errorText } from '../api';
import { DriversPanel } from './DriversPanel';

interface Props {
  open: boolean;
  onClose: () => void;
  settings: (Settings & { automationRunning?: boolean; automationTokenFile?: string }) | null;
  onSaved: () => void;
}

export function GlobalSettings({ open, onClose, settings, onSaved }: Props) {
  const t = useT();
  const { message } = AntApp.useApp();
  const [form] = Form.useForm<Settings>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (settings) form.setFieldsValue(settings);
  }, [settings, form]);

  const save = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      const next = await api.call<Settings>('settings.set', v);
      setLocale(next.locale);
      message.success(t('settings.saved'));
      onSaved();
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={t('settings.title')} open={open} onCancel={onClose} width={720} footer={null} destroyOnHidden>
      {!settings ? <Spin /> : (
        <Form form={form} layout="vertical" requiredMark={false}>
          <Tabs
            size="small"
            items={[
              {
                key: 'brain',
                label: t('settings.tabBrain'),
                children: (
                  <>
                    <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>{t('settings.brainHelp')}</Typography.Paragraph>
                    <Form.Item name="directBaseUrl" label={t('settings.baseUrl')}><Input placeholder="https://api.example.com/v1" /></Form.Item>
                    <Space style={{ display: 'flex' }} align="start">
                      <Form.Item name="directApiKey" label={t('settings.apiKey')} style={{ width: 420 }}><Input.Password placeholder="本机 Ollama / LM Studio 留空即可" /></Form.Item>
                      <Form.Item name="directModel" label={t('settings.defaultModel')} style={{ width: 220 }}><Input /></Form.Item>
                    </Space>
                    <Space style={{ display: 'flex' }} align="start">
                      <Form.Item name="maxToolRounds" label={t('settings.maxToolRounds')}><InputNumber min={1} max={200} /></Form.Item>
                      <Form.Item name="commandTimeoutMs" label={t('settings.commandTimeout')}><InputNumber min={1000} max={3600000} step={1000} /></Form.Item>
                    </Space>
                    <Typography.Title level={5} style={{ marginTop: 8 }}>{t('settings.defaults')}</Typography.Title>
                    <Space style={{ display: 'flex' }} align="start">
                      <Form.Item name="defaultProvider" label={t('settings.defaultProvider')} style={{ width: 320 }}>
                        <Select options={SELECTABLE_PROVIDERS.map((p) => ({ value: p, label: providerLabel(p) }))} />
                      </Form.Item>
                      <Form.Item name="defaultModel" label={t('settings.defaultModel')}><Input /></Form.Item>
                    </Space>
                  </>
                ),
              },
              {
                key: 'drivers',
                label: t('settings.tabDrivers'),
                children: <DriversPanel compact />,
              },
              {
                key: 'automation',
                label: t('settings.tabAutomation'),
                children: (
                  <>
                    <Space style={{ display: 'flex' }} align="start">
                      <Form.Item name="automationEnabled" label={t('settings.enabled')} valuePropName="checked" style={{ width: 160 }}><Switch /></Form.Item>
                      <Form.Item name="automationPort" label={t('settings.port')}><InputNumber min={1024} max={65535} /></Form.Item>
                    </Space>
                    <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
                      {t('settings.automationHelp', { file: settings.automationTokenFile ?? '' })}{settings.automationRunning ? <Tag color="success">{t('settings.running')}</Tag> : <Tag>{t('settings.notRunning')}</Tag>}
                    </Typography.Paragraph>
                  </>
                ),
              },
              {
                key: 'pipeline',
                label: t('settings.tabPipeline'),
                children: (
                  <>
                    <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>{t('settings.legacyRootHelp')}</Typography.Paragraph>
                    <Form.Item name="legacyBotRoot" label={t('settings.legacyRoot')}><Input placeholder="E:\\AIxiangmu\\bot" /></Form.Item>
                    <Form.Item name="pluginMarketUrl" label={t('settings.marketUrl')}><Input placeholder="https://plugins.example.com" /></Form.Item>
                    <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>{t('settings.marketUrlHelp')}</Typography.Paragraph>
                  </>
                ),
              },
              {
                key: 'language',
                label: t('settings.tabLanguage'),
                children: (
                  <>
                    <Form.Item name="locale" label={t('settings.language')}>
                      <Select options={[{ value: 'zh-CN', label: '简体中文' }, { value: 'en', label: 'English' }]} onChange={(v) => setLocale(v)} />
                    </Form.Item>
                    <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>{t('settings.languageHelp')}</Typography.Paragraph>
                  </>
                ),
              },
            ]}
          />
          <div style={{ marginTop: 16, textAlign: 'right' }}>
            <Space>
              <Button onClick={onClose}>{t('settings.close')}</Button>
              <Button type="primary" loading={saving} onClick={() => void save()}>{t('settings.save')}</Button>
            </Space>
          </div>
          <Alert style={{ marginTop: 12 }} type="warning" showIcon message={t('settings.warn')} />
        </Form>
      )}
    </Modal>
  );
}
