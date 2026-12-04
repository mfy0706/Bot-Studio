import { useEffect, useState } from 'react';
import { App as AntApp, Alert, Button, Descriptions, Spin, Tag, Typography } from 'antd';
import type { ProviderStatus } from '@shared/types';
import { providerLabel, useT } from '../i18n';
import { api, errorText } from '../api';

/** 驱动与模型：每个驱动装没装、登录没、能用哪些模型（探测不到就如实说） */
export function DriversPanel({ compact = false }: { compact?: boolean }) {
  const t = useT();
  const { message } = AntApp.useApp();
  const [catalog, setCatalog] = useState<ProviderStatus[] | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      setCatalog(await api.call<ProviderStatus[]>('providers.catalog'));
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loginTag = (s: ProviderStatus) => (s.login === 'ok' ? <Tag color="success">{t('settings.loginOk')}</Tag> : s.login === 'required' ? <Tag color="warning">{t('settings.loginRequired')}</Tag> : <Tag>{t('settings.loginUnknown')}</Tag>);

  return (
    <div>
      <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>{t('settings.driversHelp')}</Typography.Paragraph>
      <div style={{ marginBottom: 12 }}><Button onClick={() => void run()} loading={busy}>{t('settings.probe')}</Button></div>
      {!catalog ? <Spin /> : catalog.map((s) => (
        <Descriptions key={s.id} size="small" column={1} bordered title={providerLabel(s.id)} style={{ marginBottom: 12 }}>
          <Descriptions.Item label={t('settings.installed')}>{s.installed ? <Tag color="success">{s.version || t('settings.installed')}</Tag> : <Tag>{s.reason || t('settings.notInstalled')}</Tag>}</Descriptions.Item>
          <Descriptions.Item label="Login">{loginTag(s)}<span className="muted">{s.loginDetail}</span></Descriptions.Item>
          <Descriptions.Item label={t('settings.models')}>
            {s.models.length ? s.models.slice(0, 40).map((m) => <Tag key={m.id} color={m.isDefault ? 'processing' : 'default'}>{m.label ? `${m.label} (${m.id})` : m.id}</Tag>) : <span className="muted">{s.modelsReason || t('settings.noModels')}</span>}
            {s.models.length > 40 && <span className="muted">+{s.models.length - 40}</span>}
          </Descriptions.Item>
        </Descriptions>
      ))}
      {!compact && <Alert type="warning" showIcon message={t('settings.warn')} />}
    </div>
  );
}
