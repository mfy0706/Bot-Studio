// 任务设置：名称/称号/描述/指令/浏览器/记忆/自动化/文件夹/新对话/压缩上下文/删除历史/成员与负责人。
// 布局参照 OpenBot 的 ChannelEditor；"浏览器"这一项我们的成员暂时没有浏览器能力，如实标注未接入。
import { useEffect, useMemo, useState } from 'react';
import { App as AntApp, Avatar as AntAvatar, Button, Drawer, Input, Popconfirm, Select, Switch, Tag } from 'antd';
import { CrownOutlined, DeleteOutlined, FolderOutlined, PlusOutlined } from '@ant-design/icons';
import type { AgentView, Channel, Routine } from '@shared/types';
import { api, errorText } from '../api';
import { useT } from '../i18n';
import { avatarColor } from '../avatarColor';

interface Props {
  open: boolean;
  channel: Channel;
  agents: AgentView[];
  routines: Routine[];
  onClose: () => void;
  onChanged: (c: Channel) => void;
  onMessagesReset: () => void;
}

export function ChannelSettings({ open, channel, agents, routines, onClose, onChanged, onMessagesReset }: Props) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [draft, setDraft] = useState(channel);
  const [saving, setSaving] = useState(false);
  const [addMember, setAddMember] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDraft(channel);
  }, [channel]);

  const memberAgents = useMemo(() => channel.members.map((id) => agents.find((a) => a.id === id)).filter(Boolean) as AgentView[], [channel.members, agents]);
  const outsiders = agents.filter((a) => !channel.members.includes(a.id));
  const routineCount = routines.filter((r) => channel.members.includes(r.agentId)).length;

  const save = async (patch: Partial<Channel>) => {
    setSaving(true);
    try {
      const c = await api.call<Channel>('channels.update', channel.id, patch);
      onChanged(c);
      message.success(t('channel.saved'));
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const setLead = async (agentId: string) => {
    try {
      const c = await api.call<Channel>('channels.update', channel.id, { leadAgentId: agentId });
      onChanged(c);
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const removeMember = async (agentId: string) => {
    if (channel.members.length <= 1) return message.warning(t('channel.keepOne'));
    try {
      const c = await api.call<Channel>('channels.update', channel.id, { members: channel.members.filter((x) => x !== agentId) });
      onChanged(c);
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const addOne = async () => {
    if (!addMember) return;
    try {
      const c = await api.call<Channel>('channels.update', channel.id, { members: [...channel.members, addMember] });
      setAddMember(null);
      onChanged(c);
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const pickFolder = async () => {
    try {
      const p = await api.pickFolder();
      if (p && !draft.folders.includes(p)) setDraft({ ...draft, folders: [...draft.folders, p] });
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const clear = async () => {
    setBusy(true);
    try {
      await api.call('channels.clear', channel.id);
      onMessagesReset();
      message.success(t('channel.cleared'));
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const compress = async () => {
    setBusy(true);
    try {
      await api.call('channels.compress', channel.id);
      message.info(t('channel.compressStarted'));
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer open={open} onClose={onClose} width={430} title={t('channel.settings')} className="channel-settings-drawer">
      <div className="cs-block">
        <label className="field-label">{t('channel.name')}</label>
        <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} onBlur={() => draft.name !== channel.name && void save({ name: draft.name })} />
        <label className="field-label">{t('channel.title')}</label>
        <Input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} onBlur={() => draft.title !== channel.title && void save({ title: draft.title })} />
        <label className="field-label">{t('channel.description')}</label>
        <Input.TextArea value={draft.description} autoSize={{ minRows: 2, maxRows: 4 }} placeholder={t('channel.descriptionPlaceholder')} onChange={(e) => setDraft({ ...draft, description: e.target.value })} onBlur={() => draft.description !== channel.description && void save({ description: draft.description })} />
        <label className="field-label">{t('channel.instructions')}</label>
        <Input.TextArea value={draft.instructions} autoSize={{ minRows: 3, maxRows: 8 }} placeholder={t('channel.instructionsPlaceholder')} onChange={(e) => setDraft({ ...draft, instructions: e.target.value })} onBlur={() => draft.instructions !== channel.instructions && void save({ instructions: draft.instructions })} />
      </div>

      <div className="cs-row">
        <span className="cs-row-label">{t('channel.browser')}</span>
        <span className="cs-row-value muted">{t('channel.browserUnsupported')}</span>
      </div>

      <div className="cs-row">
        <span className="cs-row-label">{t('channel.keepMemory')}</span>
        <Switch size="small" checked={draft.keepMemory} loading={saving} onChange={(v) => { setDraft({ ...draft, keepMemory: v }); void save({ keepMemory: v }); }} />
      </div>
      <p className="field-hint">{t('channel.keepMemoryHint')}</p>

      <div className="cs-row">
        <span className="cs-row-label">{t('channel.memory')}</span>
        <span className="cs-row-value">{channel.summary ? t('channel.summaryOne', { n: channel.summary.length }) : t('channel.summaryNone')}</span>
      </div>
      {channel.summary && <pre className="channel-summary">{channel.summary}</pre>}

      <div className="cs-row">
        <span className="cs-row-label">{t('channel.routines')}</span>
        <span className="cs-row-value">{t('channel.routineCount', { n: routineCount })}</span>
      </div>

      <div className="cs-row" style={{ alignItems: 'flex-start' }}>
        <span className="cs-row-label">{t('channel.folders')}</span>
        <div className="cs-folders">
          {draft.folders.length === 0 && <span className="muted">{t('channel.noFolders')}</span>}
          {draft.folders.map((f) => (
            <Tag
              key={f}
              icon={<FolderOutlined />}
              className="folder-tag"
              closable
              onClose={() => {
                const folders = draft.folders.filter((x) => x !== f);
                setDraft({ ...draft, folders });
                void save({ folders });
              }}
            >
              {f}
            </Tag>
          ))}
          <Button size="small" type="text" icon={<PlusOutlined />} onClick={() => void pickFolder()}>{t('channel.addFolder')}</Button>
          {draft.folders.length !== channel.folders.length && (
            <Button size="small" type="primary" onClick={() => void save({ folders: draft.folders })}>{t('channel.saveFolders')}</Button>
          )}
        </div>
      </div>

      <div className="cs-actions">
        <div className="cs-action">
          <div><div className="cs-action-title">{t('channel.newChat')}</div><div className="cs-action-desc">{t('channel.newChatDesc')}</div></div>
          <Popconfirm title={t('channel.clearConfirm')} onConfirm={() => void clear()}><Button loading={busy}>{t('channel.start')}</Button></Popconfirm>
        </div>
        <div className="cs-action">
          <div><div className="cs-action-title">{t('channel.compress')}</div><div className="cs-action-desc">{t('channel.compressDesc')}</div></div>
          <Button loading={busy} onClick={() => void compress()}>{t('channel.compressNow')}</Button>
        </div>
        <div className="cs-action">
          <div><div className="cs-action-title danger">{t('channel.deleteHistory')}</div><div className="cs-action-desc">{t('channel.deleteHistoryDesc')}</div></div>
          <Popconfirm title={t('channel.clearConfirm')} onConfirm={() => void clear()}><Button danger icon={<DeleteOutlined />} loading={busy}>{t('channel.delete')}</Button></Popconfirm>
        </div>
      </div>

      <div className="cs-members">
        <div className="cs-members-head">
          <span>{t('channel.members')}</span>
          <span className="muted">{t('channel.leadBadge')}</span>
        </div>
        {memberAgents.map((a) => (
          <div key={a.id} className="cs-member">
            <AntAvatar size={26} style={{ background: avatarColor(a.id), fontSize: 12 }}>{a.name.slice(0, 1)}</AntAvatar>
            <span className="cm-name">{a.name}</span>
            {channel.leadAgentId === a.id ? (
              <Tag color="gold" bordered={false} icon={<CrownOutlined />}>{t('channel.leadTag')}</Tag>
            ) : (
              <Button size="small" type="text" icon={<CrownOutlined />} onClick={() => void setLead(a.id)}>{t('channel.setLead')}</Button>
            )}
            <Button size="small" type="text" danger onClick={() => void removeMember(a.id)}>{t('channel.remove')}</Button>
          </div>
        ))}
        {outsiders.length > 0 && (
          <div className="cs-add-member">
            <Select
              size="small"
              placeholder={t('channel.addMember')}
              value={addMember}
              onChange={setAddMember}
              style={{ flex: 1 }}
              options={outsiders.map((a) => ({ value: a.id, label: a.name }))}
            />
            <Button size="small" disabled={!addMember} onClick={() => void addOne()}>{t('channel.add')}</Button>
          </div>
        )}
      </div>
    </Drawer>
  );
}