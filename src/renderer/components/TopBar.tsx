import { useEffect, useState } from 'react';
import { App as AntApp, Avatar, Dropdown, Modal, Select } from 'antd';
import { FolderOpenOutlined, RobotOutlined, StopOutlined, UserOutlined } from '@ant-design/icons';
import type { ProfileInfo } from '@shared/types';
import { api, errorText } from '../api';
import { useT } from '../i18n';

export type TopView = 'chat' | 'workflow' | 'schedule' | 'plugins' | 'drivers' | 'settings' | 'browser' | 'queue' | 'usage';

interface Props {
  locale: 'zh-CN' | 'en';
  onLocale: (l: 'zh-CN' | 'en') => void;
  version: string;
  agents: Array<{ id: string; name: string }>;
}

const fmtBytes = (n: number): string => {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
};

export function TopBar({ locale, onLocale, version, agents }: Props) {
  const t = useT();
  const { message, modal } = AntApp.useApp();
  const [profile, setProfile] = useState<ProfileInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [stopAllOpen, setStopAllOpen] = useState(false);
  const [stopMain, setStopMain] = useState('');
  const [stopping, setStopping] = useState(false);

  const load = async () => {
    try {
      setProfile(await api.call<ProfileInfo>('profile.get'));
    } catch (e) {
      message.error(errorText(e));
    }
  };

  useEffect(() => {
    void load();
    // 只在打开个人中心时刷新，不轮询
  }, []);

  const openStopAll = () => {
    if (!agents.length) {
      message.warning(t('top.stopAllNoAgents'));
      return;
    }
    const saved = localStorage.getItem('bs.stopAllMain');
    setStopMain(saved && agents.some((a) => a.id === saved) ? saved : agents[0]!.id);
    setStopAllOpen(true);
  };

  const doStopAll = async () => {
    setStopping(true);
    try {
      const r = await api.call<{ interrupted: number; cancelled: number }>('chat.stopAll', { mainAgentId: stopMain });
      localStorage.setItem('bs.stopAllMain', stopMain);
      message.success(t('top.stopAllDone', { n: r?.interrupted ?? 0, m: r?.cancelled ?? 0 }));
      setStopAllOpen(false);
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setStopping(false);
    }
  };

  const openProfile = () => {
    void load();
    setOpen(true);
  };

  const openDataDir = async () => {
    if (!profile) return;
    await api.openPath(profile.dataDir);
  };

  return (
    <header className="topbar">
      <div className="logo"><span className="logo-badge"><RobotOutlined /></span>Bot Studio</div>
      <div className="topbar-right">
        <button className="stopall-btn" onClick={openStopAll} title={t('top.stopAllDesc')}>
          <StopOutlined /> {t('top.stopAll')}
        </button>
        <span className="pill">{t('top.local')} · v{version}</span>
        <Select
          size="small"
          value={locale}
          onChange={onLocale}
          style={{ width: 96 }}
          options={[{ value: 'zh-CN', label: '简体中文' }, { value: 'en', label: 'English' }]}
        />
        <Dropdown
          trigger={['click']}
          menu={{
            items: [
              { key: 'profile', icon: <UserOutlined />, label: t('profile.title') },
              { key: 'dir', icon: <FolderOpenOutlined />, label: t('profile.openDataDir') },
            ],
            onClick: ({ key }) => {
              if (key === 'profile') openProfile();
              if (key === 'dir') void openDataDir();
            },
          }}
        >
          <button className="avatar-btn" aria-label={t('profile.title')}>
            <Avatar size={26} style={{ background: '#8b6cf6', fontSize: 12 }}>
              {(profile?.user ?? '?').slice(0, 1).toUpperCase()}
            </Avatar>
          </button>
        </Dropdown>
      </div>

      <Modal
        open={stopAllOpen}
        title={<span><StopOutlined /> {t('top.stopAll')}</span>}
        okText={t('top.stopAllOk')}
        cancelText={t('top.stopAllCancel')}
        okButtonProps={{ danger: true, loading: stopping }}
        onOk={() => void doStopAll()}
        onCancel={() => setStopAllOpen(false)}
        width={520}
      >
        <p className="field-hint">{t('top.stopAllDesc')}</p>
        <div className="stopall-main-row">
          <span>{t('top.stopAllMain')}</span>
          <Select
            style={{ width: 240 }}
            value={stopMain}
            onChange={setStopMain}
            options={agents.map((a) => ({ value: a.id, label: a.name }))}
          />
        </div>
        <p className="field-hint">{t('top.stopAllHint')}</p>
      </Modal>

      <Modal open={open} onCancel={() => setOpen(false)} footer={null} width={520} title={t('profile.title')}>
        {profile ? (
          <div className="profile">
            <div className="profile-head">
              <Avatar size={48} style={{ background: '#8b6cf6', fontSize: 20 }}>{(profile.user || '?').slice(0, 1).toUpperCase()}</Avatar>
              <div>
                <div className="profile-name">{profile.user}</div>
                <div className="profile-sub">{profile.host} · {profile.platform}</div>
              </div>
            </div>

            <div className="profile-stats">
              {[
                [t('profile.agents'), profile.counts.agents],
                [t('profile.threads'), profile.counts.threads],
                [t('profile.messages'), profile.counts.messages],
                [t('profile.channels'), profile.counts.channels],
                [t('profile.routines'), profile.counts.routines],
                [t('profile.plugins'), profile.counts.plugins],
              ].map(([label, value]) => (
                <div key={String(label)} className="profile-stat">
                  <div className="profile-stat-value">{String(value)}</div>
                  <div className="profile-stat-label">{String(label)}</div>
                </div>
              ))}
            </div>

            <div className="profile-rows">
              <div className="profile-row"><span>{t('profile.version')}</span><span className="muted">v{profile.version}</span></div>
              <div className="profile-row"><span>{t('profile.storage')}</span><span className="muted">{fmtBytes(profile.storageBytes)}</span></div>
              <div className="profile-row">
                <span>{t('profile.automation')}</span>
                <span className="muted">{profile.automation.enabled ? `${t('profile.on')} · ${profile.automation.port}` : t('profile.off')}</span>
              </div>
              <div className="profile-row">
                <span>{t('profile.dataDir')}</span>
                <span className="muted profile-path" title={profile.dataDir}>{profile.dataDir}</span>
              </div>
            </div>

            <div className="profile-actions">
              <button className="profile-open" onClick={() => void openDataDir()}><FolderOpenOutlined /> {t('profile.openDataDir')}</button>
            </div>
            <p className="field-hint">{t('profile.localHint')}</p>
          </div>
        ) : (
          <div className="muted">{t('profile.loading')}</div>
        )}
      </Modal>
    </header>
  );
}