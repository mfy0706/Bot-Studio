import { useEffect, useRef, useState } from 'react';
import { App as AntApp, Button, Input, Space } from 'antd';
import { api, errorText } from '../api';
import { useT } from '../i18n';

interface Props {
  agentId: string | null;
  workspacePath: string;
}

interface Line {
  at: string;
  text: string;
  kind: 'cmd' | 'out';
}

/** 右侧终端：老板亲自在某个队友的工作区执行命令，实时看输出。 */
export function TerminalPanel({ agentId, workspacePath }: Props) {
  const t = useT();
  const { message } = AntApp.useApp();
  const [cmd, setCmd] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (!agentId) return;
    return api.onEvent((evt) => {
      if (evt.type === 'terminal-output' && evt.agentId === agentId && evt.chunk) {
        setLines((ls) => [...ls, { at: new Date().toLocaleTimeString(), text: evt.chunk, kind: 'out' }]);
      }
    });
  }, [agentId]);

  useEffect(() => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  const run = async () => {
    if (!agentId || !cmd.trim()) return;
    setBusy(true);
    setLines((ls) => [...ls, { at: new Date().toLocaleTimeString(), text: `${cmd}\n`, kind: 'cmd' }]);
    try {
      const r = await api.call<{ code: number | null; output: string }>('terminal.run', agentId, cmd);
      if (r.code !== null && r.code !== 0) setLines((ls) => [...ls, { at: new Date().toLocaleTimeString(), text: `\n（退出码 ${r.code}）\n`, kind: 'out' }]);
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setBusy(false);
      setCmd('');
    }
  };

  return (
    <div className="terminal">
      <pre ref={box} className="term-box">{lines.map((l, i) => <span key={i} className={l.kind === 'cmd' ? 'term-cmd' : ''}>{l.kind === 'cmd' ? `> ${l.text}` : l.text}</span>)}</pre>
      <Space.Compact style={{ width: '100%', marginTop: 8 }}>
        <Input value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder={t('terminal.placeholder')} onPressEnter={() => void run()} disabled={busy} />
        <Button type="primary" onClick={() => void run()} loading={busy}>{t('terminal.run')}</Button>
      </Space.Compact>
      <div className="muted" style={{ marginTop: 6 }}>{t('terminal.help', { path: workspacePath })}</div>
    </div>
  );
}
