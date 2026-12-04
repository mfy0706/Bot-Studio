import { AgentConfig, AgentView } from '@shared/types';
import { Tooltip } from 'antd';
import { UnorderedListOutlined, CodeOutlined, ClockCircleOutlined, RobotOutlined, SettingOutlined, CloseOutlined, GlobalOutlined, ReadOutlined } from '@ant-design/icons';
import { useT } from '../i18n';
import { QueuePanel } from './QueuePanel';
import { TerminalPanel } from './TerminalPanel';
import { RoutinesPanel } from './RoutinesPanel';
import { AgentSettings } from './AgentSettings';
import { BrowserPanel } from './BrowserPanel';
import { KnowledgePanel } from './KnowledgePanel';

export type PanelTab = 'queue' | 'terminal' | 'routines' | 'agent' | 'agentSettings' | 'browser' | 'knowledge';

interface Props {
  tab: PanelTab;
  onTab: (t: PanelTab) => void;
  onClose: () => void;
  agent: AgentView | null;
  routines: import('@shared/types').Routine[];
  onPause: (v: boolean) => void;
  onAgentSaved: () => void;
}

/** 右侧面板：队列 / 终端 / 定时 / 记忆·技能 / 队友设置 / 驱动 */
export function RightPanel({ tab, onTab, onClose, agent, routines, onPause, onAgentSaved }: Props) {
  const t = useT();
  const tabs: Array<{ key: PanelTab; label: string; icon: React.ReactNode }> = [
    { key: 'queue', label: t('panel.queue'), icon: <UnorderedListOutlined /> },
    { key: 'terminal', label: t('panel.terminal'), icon: <CodeOutlined /> },
    { key: 'routines', label: t('panel.routines'), icon: <ClockCircleOutlined /> },
    { key: 'agent', label: t('panel.agent'), icon: <RobotOutlined /> },
    { key: 'agentSettings', label: t('panel.settings'), icon: <SettingOutlined /> },
    { key: 'browser', label: t('panel.browser'), icon: <GlobalOutlined /> },
    { key: 'knowledge', label: t('panel.knowledge'), icon: <ReadOutlined /> },
  ];
  return (
    <aside className="panel">
      <div className="panel-tabs">
        {tabs.map((x) => (
          <Tooltip key={x.key} title={x.label}>
            <button className={tab === x.key ? 'active' : ''} onClick={() => onTab(x.key)} aria-label={x.label}>{x.icon}</button>
          </Tooltip>
        ))}
        <button className="icon-btn close" onClick={onClose} style={{ width: 28, height: 28 }} aria-label="close"><CloseOutlined /></button>
      </div>
      <div className="panel-body">
        {tab === 'queue' && <QueuePanel agentId={agent?.id ?? null} paused={agent?.paused ?? false} onPause={onPause} />}
        {tab === 'terminal' && <TerminalPanel agentId={agent?.id ?? null} workspacePath={agent?.workspacePath ?? ''} />}
        {tab === 'routines' && <RoutinesPanel agentId={agent?.id ?? null} routines={routines} />}
        {tab === 'agent' && agent && <AgentSettings agent={agent as AgentConfig} defaults={{ provider: 'direct', model: '' }} onSaved={onAgentSaved} initialTab="memory" />}
        {tab === 'browser' && <BrowserPanel />}
        {tab === 'knowledge' && <KnowledgePanel agentId={agent?.id ?? null} agentName={agent?.name} />}
        {tab === 'agentSettings' && (agent ? <AgentSettings agent={agent as AgentConfig} defaults={{ provider: 'direct', model: '' }} onSaved={onAgentSaved} initialTab="basic" /> : <div className="muted">{t('app.select')}</div>)}
      </div>
    </aside>
  );
}
