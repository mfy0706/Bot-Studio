// 队列整页：左边选助手，右边看这个助手的队列。复用 QueuePanel，避免两套逻辑。
import { useMemo, useState } from 'react';
import { Empty, Tag } from 'antd';
import { LeftOutlined, UnorderedListOutlined } from '@ant-design/icons';
import type { AgentView } from '@shared/types';
import { useT } from '../i18n';
import { Avatar } from './ConversationList';
import { QueuePanel } from './QueuePanel';

interface Props {
  agents: AgentView[];
  initialAgentId: string | null;
  onBack: () => void;
  onPause: (agentId: string, paused: boolean) => void;
}

export function QueuePage({ agents, initialAgentId, onBack, onPause }: Props) {
  const t = useT();
  const visible = useMemo(() => agents.filter((a) => !a.hidden), [agents]);
  const [picked, setPicked] = useState<string | null>(null);
  const agentId = (picked && visible.some((a) => a.id === picked) ? picked : null)
    ?? (initialAgentId && visible.some((a) => a.id === initialAgentId) ? initialAgentId : null)
    ?? visible[0]?.id
    ?? null;
  const agent = visible.find((a) => a.id === agentId) ?? null;

  return (
    <section className="main queue-page">
      <div className="chat-head">
        <button className="icon-btn" onClick={onBack} aria-label="back"><LeftOutlined /></button>
        <UnorderedListOutlined />
        <span className="name">{t('queue.pageTitle')}</span>
        <span className="sub">{t('queue.pageSub')}</span>
      </div>
      <div className="queue-page-body">
        <div className="queue-agents">
          {visible.length === 0 && <Empty description={t('queue.pageEmpty')} />}
          {visible.map((a) => (
            <button
              key={a.id}
              className={`queue-agent ${a.id === agentId ? 'active' : ''}`}
              onClick={() => setPicked(a.id)}
            >
              <Avatar agent={a} size="sm" />
              <span className="queue-agent-name">{a.name}</span>
              {a.queueLength > 0 && <Tag className="badge">{a.queueLength}</Tag>}
              {a.paused && <Tag color="warning">{t('queue.pausedTag')}</Tag>}
            </button>
          ))}
        </div>
        <div className="queue-detail">
          {agent ? (
            <QueuePanel agentId={agent.id} paused={agent.paused} onPause={(v) => onPause(agent.id, v)} />
          ) : (
            <Empty description={t('queue.pick')} />
          )}
        </div>
      </div>
    </section>
  );
}
