// 资料库：把助手工作区里的文件汇总成一处（所有文件 / 最近 / 未归档 / 按智能体 / 搜索）。
// 交互参照 OpenBot 的资料库：网格/列表切换、点开文件、在文件夹中显示、归档。
import { useMemo, useState } from 'react';
import { App as AntApp, Button, Dropdown, Empty, Segmented, Spin } from 'antd';
import {
  AppstoreOutlined, ClockCircleOutlined, DeleteOutlined, FileImageOutlined, FileTextOutlined,
  FileUnknownOutlined, InboxOutlined, MoreOutlined, ReloadOutlined, UnorderedListOutlined, ExportOutlined, FolderOpenOutlined,
} from '@ant-design/icons';
import type { LibraryItem } from '@shared/types';
import { api, errorText } from '../api';
import { useT } from '../i18n';
import { avatarColor } from '../avatarColor';
import type { LibraryScope } from './ConversationList';

interface Props {
  items: LibraryItem[];
  loading: boolean;
  scope: LibraryScope;
  agents: Array<{ id: string; name: string }>;
  onReload: () => void;
}

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
const when = (iso: string) => {
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return d.toLocaleDateString();
};

export function LibraryView({ items, loading, scope, agents, onReload }: Props) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [mode, setMode] = useState<'grid' | 'list'>('grid');

  const title = useMemo(() => {
    if (scope.kind === 'all') return t('library.all');
    if (scope.kind === 'recent') return t('library.recent');
    if (scope.kind === 'unfiled') return t('library.unfiled');
    return agents.find((a) => a.id === scope.agentId)?.name ?? t('library.title');
  }, [scope, agents, t]);

  const open = async (it: LibraryItem) => {
    try {
      await api.openPath(it.path);
    } catch (e) {
      message.error(errorText(e));
    }
  };
  const reveal = async (it: LibraryItem) => {
    try {
      await api.revealPath(it.path);
    } catch (e) {
      message.error(errorText(e));
    }
  };
  const setArchived = async (it: LibraryItem, archived: boolean) => {
    try {
      await api.call(archived ? 'library.archive' : 'library.unarchive', it.path);
      onReload();
      message.success(archived ? t('library.archive') : t('library.unarchive'));
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const menu = (it: LibraryItem) => ({
    items: [
      { key: 'open', icon: <ExportOutlined />, label: t('library.open') },
      { key: 'reveal', icon: <FolderOpenOutlined />, label: t('library.reveal') },
      { type: 'divider' as const },
      { key: 'archive', icon: <DeleteOutlined />, label: it.archived ? t('library.unarchive') : t('library.archive'), danger: !it.archived },
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === 'open') void open(it);
      else if (key === 'reveal') void reveal(it);
      else void setArchived(it, !it.archived);
    },
  });

  return (
    <section className="main library-view">
      <div className="chat-head">
        <span className="name">{title}</span>
        <span className="sub">{items.length}</span>
        <div className="right">
          <Button size="small" icon={<ReloadOutlined />} onClick={onReload}>{t('plugins.reload')}</Button>
          <Segmented
            size="small"
            value={mode}
            onChange={(v) => setMode(v as 'grid' | 'list')}
            options={[
              { value: 'grid', icon: <AppstoreOutlined />, title: t('library.grid') },
              { value: 'list', icon: <UnorderedListOutlined />, title: t('library.list') },
            ]}
          />
        </div>
      </div>

      <div className="chat-scroll">
        <div className="library-wrap">
          {loading ? (
            <div className="plugins-loading"><Spin /></div>
          ) : items.length === 0 ? (
            <div className="library-empty">
              <div className="library-empty-icon"><InboxOutlined /></div>
              <h3>{t('library.empty')}</h3>
              <p>{t('library.emptyHint')}</p>
            </div>
          ) : mode === 'grid' ? (
            <div className="library-grid">
              {items.map((it) => (
                <article key={it.path} className="library-card" onClick={() => void open(it)}>
                  <div className="library-thumb">{thumb(it)}</div>
                  <div className="library-meta">
                    <div className="library-name" title={it.path}>{it.name}</div>
                    <div className="library-sub">
                      <span className="lib-agent" style={{ background: avatarColor(it.agentId) }}>{it.agentName.slice(0, 1)}</span>
                      {it.agentName} · {kb(it.size)} · {when(it.mtime)}
                    </div>
                  </div>
                  <span className="library-more" onClick={(e) => e.stopPropagation()}>
                    <Dropdown menu={menu(it)} trigger={['click']}>
                      <Button size="small" type="text" icon={<MoreOutlined />} />
                    </Dropdown>
                  </span>
                </article>
              ))}
            </div>
          ) : (
            <div className="library-table">
              <div className="library-row head">
                <span>{t('library.title')}</span><span>{t('library.owner')}</span><span>{t('library.size')}</span><span>{t('library.modified')}</span><span />
              </div>
              {items.map((it) => (
                <div key={it.path} className="library-row" onClick={() => void open(it)}>
                  <span className="library-cell name">{iconOf(it)} <span title={it.path}>{it.name}</span></span>
                  <span className="library-cell">{it.agentName}</span>
                  <span className="library-cell">{kb(it.size)}</span>
                  <span className="library-cell">{when(it.mtime)}</span>
                  <span className="library-cell right" onClick={(e) => e.stopPropagation()}>
                    <Dropdown menu={menu(it)} trigger={['click']}>
                      <Button size="small" type="text" icon={<MoreOutlined />} />
                    </Dropdown>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function iconOf(it: LibraryItem) {
  if (it.kind === 'image') return <FileImageOutlined />;
  if (it.kind === 'text') return <FileTextOutlined />;
  return <FileUnknownOutlined />;
}

function thumb(it: LibraryItem) {
  if (it.kind !== 'image') return <span className="library-icon">{iconOf(it)}</span>;
  const src = `file:///${encodeURI(it.path.replace(/\\/g, '/'))}`;
  return <img src={src} alt={it.name} onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />;
}