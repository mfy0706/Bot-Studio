// 对话页「加入插件」：把插件复制进这个助手的工作区，之后这个助手一直带着它干活。
// 只影响当前助手——别的助手不会被顺手塞一份。
import { useCallback, useEffect, useState } from 'react';
import { App as AntApp, Button, Empty, Modal, Spin, Tag } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import type { AgentPluginsView } from '@shared/types';
import { api, errorText } from '../api';
import { useT } from '../i18n';

interface Props {
  agentId: string;
  agentName: string;
  /** 助手名字+职责描述：用来按类型推荐插件（匹配上的排前面、带「推荐」标） */
  agentDesc?: string;
  open: boolean;
  onClose: () => void;
}

/** 按助手描述给插件打推荐分：名字/职责里的词出现在插件名或描述里就加分 */
function recommendSort<T extends { name?: string; description?: string }>(items: T[], agentDesc?: string): Array<T & { recScore: number }> {
  const tokens = (agentDesc ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2);
  return items
    .map((p, i) => {
      const hay = `${p.name ?? ''} ${p.description ?? ''}`.toLowerCase();
      let score = 0;
      for (const w of tokens) if (hay.includes(w)) score += 1;
      return { p, i, score };
    })
    .sort((a, b) => (b.score - a.score) || (a.i - b.i))
    .map((x) => ({ ...x.p, recScore: x.score }));
}

export function AgentPluginsModal({ agentId, agentName, agentDesc, open, onClose }: Props) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [data, setData] = useState<AgentPluginsView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.call<AgentPluginsView>('plugins.agent.list', agentId));
      setErr(null);
    } catch (e) {
      setErr(errorText(e));
      setData(null);
    }
  }, [agentId]);

  useEffect(() => {
    if (!open) return;
    setData(null);
    void load();
  }, [open, load]);

  const join = async (id: string) => {
    setBusy(id);
    try {
      await api.call('plugins.agent.join', agentId, id);
      await load();
      message.success(t('plugins.joined'));
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const leave = async (id: string) => {
    setBusy(id);
    try {
      await api.call('plugins.agent.remove', agentId, id);
      await load();
      message.success(t('plugins.left'));
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      title={`${t('plugins.joinTitle')} · ${agentName}`}
      open={open}
      onCancel={onClose}
      footer={null}
      width={640}
      destroyOnHidden
    >
      {err ? (
        <div className="market-error">
          <div className="market-error-title">{err}</div>
          <Button size="small" onClick={() => void load()}>{t('plugins.retry')}</Button>
        </div>
      ) : data === null ? (
        <div className="plugins-loading"><Spin /></div>
      ) : data.available.length === 0 ? (
        <Empty description={t('plugins.empty')} image={Empty.PRESENTED_IMAGE_SIMPLE} />
      ) : (
        <>
          <p className="plugins-sub">{t('plugins.joinHint', { name: agentName })}</p>
          <div className="agent-plugin-list">
            {recommendSort(data.available, `${agentName} ${agentDesc ?? ''}`).slice(0, 40).map((p) => (
              <div className={`agent-plugin-row ${p.joined ? 'on' : ''}`} key={p.id}>
                <span className="plugin-icon" style={{ background: p.color || '#8b6cf6' }}>{(p.name || '?').slice(0, 1)}</span>
                <div className="agent-plugin-main">
                  <div className="agent-plugin-name">
                    {p.name}
                    {p.recScore > 0 && <Tag color="orange" bordered={false}>{t('plugins.recommend')}</Tag>}
                    {p.kind === 'mcp' || Boolean(p.mcp) ? <Tag color="green" bordered={false}>MCP</Tag> : null}
                    {p.joined && <Tag color="green" bordered={false}>{t('plugins.joinedTag')}</Tag>}
                  </div>
                  <div className="agent-plugin-desc">{p.description}</div>
                </div>
                {p.joined ? (
                  <Button danger size="small" icon={<DeleteOutlined />} loading={busy === p.id} onClick={() => void leave(p.id)}>
                    {t('plugins.leave')}
                  </Button>
                ) : (
                  <Button type="primary" size="small" icon={<PlusOutlined />} loading={busy === p.id} onClick={() => void join(p.id)}>
                    {t('plugins.join')}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}
