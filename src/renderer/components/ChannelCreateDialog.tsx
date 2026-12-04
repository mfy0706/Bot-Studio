// 新建任务（频道）：选名称 → 勾助手 → 选本地文件夹 → 指定负责人 → 创建。
// 对应 OpenBot 的 ChannelCreateDialog，但按你的要求把"本地文件夹"提前到创建时就能选。
import { useEffect, useMemo, useState } from 'react';
import { App as AntApp, Avatar as AntAvatar, Button, Checkbox, Input, Modal, Select, Tag } from 'antd';
import { FolderOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import type { AgentView, Channel } from '@shared/types';
import { api, errorText } from '../api';
import { useT } from '../i18n';
import { avatarColor } from '../avatarColor';

interface Props {
  open: boolean;
  agents: AgentView[];
  /** 打开时预选的成员（右键"移动到 → 新建任务"） */
  initialMembers?: string[];
  onClose: () => void;
  onCreated: (c: Channel) => void;
}

export function ChannelCreateDialog({ open, agents, initialMembers, onClose, onCreated }: Props) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [name, setName] = useState('');
  const [q, setQ] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const [lead, setLead] = useState<string | null>(null);
  const [folders, setFolders] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName('');
    setQ('');
    const pre = (initialMembers ?? []).filter((id) => agents.some((a) => a.id === id));
    setMembers(pre);
    setLead(pre[0] ?? null);
    setFolders([]);
  }, [open, initialMembers, agents]);

  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    return agents.filter((a) => !k || `${a.name} ${a.title ?? ''}`.toLowerCase().includes(k));
  }, [agents, q]);

  const toggle = (id: string, on: boolean) => {
    setMembers((prev) => {
      const next = on ? [...prev, id] : prev.filter((x) => x !== id);
      setLead((cur) => (cur && next.includes(cur) ? cur : (next[0] ?? null)));
      return next;
    });
  };

  const pickFolder = async () => {
    try {
      const p = await api.pickFolder();
      if (p && !folders.includes(p)) setFolders([...folders, p]);
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const create = async () => {
    if (!name.trim()) return message.warning(t('channel.needName'));
    if (members.length === 0) return message.warning(t('channel.needMember'));
    setSaving(true);
    try {
      const c = await api.call<Channel>('channels.create', { name: name.trim(), members, leadAgentId: lead ?? members[0], folders });
      message.success(t('channel.created'));
      onCreated(c);
      onClose();
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={520}
      title={null}
      destroyOnHidden
      className="channel-create-modal"
    >
      <div className="channel-create">
        <label className="field-label">{t('channel.name')}</label>
        <Input value={name} onChange={(e) => setName(e.target.value.slice(0, 80))} placeholder={t('channel.namePlaceholder')} autoFocus />

        <label className="field-label" style={{ marginTop: 16 }}>{t('channel.addMembers')}</label>
        <Input prefix={<SearchOutlined />} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('channel.searchAgents')} allowClear />

        <div className="channel-member-list">
          {agents.length === 0 && <div className="muted" style={{ padding: 14 }}>{t('channel.noAgents')}</div>}
          {shown.map((a) => {
            const on = members.includes(a.id);
            return (
              <label key={a.id} className={`channel-member-row ${on ? 'on' : ''}`}>
                <Checkbox checked={on} onChange={(e) => toggle(a.id, e.target.checked)} />
                <AntAvatar size={26} style={{ background: avatarColor(a.id), fontSize: 12 }}>{a.name.slice(0, 1)}</AntAvatar>
                <span className="cm-name">{a.name}</span>
                <span className="cm-title">{a.title || t('channel.general')}</span>
              </label>
            );
          })}
        </div>

        <label className="field-label" style={{ marginTop: 16 }}>{t('channel.folders')}</label>
        <div className="channel-folders">
          {folders.length === 0 && <span className="muted">{t('channel.noFolders')}</span>}
          {folders.map((f) => (
            <Tag key={f} closable onClose={() => setFolders(folders.filter((x) => x !== f))} icon={<FolderOutlined />} className="folder-tag">
              {f}
            </Tag>
          ))}
        </div>
        <Button size="small" icon={<PlusOutlined />} onClick={() => void pickFolder()}>{t('channel.addFolder')}</Button>
        <p className="field-hint">{t('channel.folderHint')}</p>

        {members.length > 0 && (
          <>
            <label className="field-label" style={{ marginTop: 16 }}>{t('channel.lead')}</label>
            <Select
              value={lead ?? members[0]}
              onChange={setLead}
              style={{ width: '100%' }}
              options={members.map((id) => ({ value: id, label: agents.find((a) => a.id === id)?.name ?? id }))}
            />
            <p className="field-hint">{t('channel.leadHint')}</p>
          </>
        )}

        <div className="channel-create-foot">
          <Button onClick={onClose}>{t('channel.cancel')}</Button>
          <Button type="primary" loading={saving} disabled={!name.trim() || members.length === 0} onClick={() => void create()}>
            {t('channel.create')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}