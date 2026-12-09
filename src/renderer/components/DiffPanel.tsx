// 任务隔离副本与代码改动：一个任务一份 git worktree，老板按行看改动、按行写批注，
// 确认后把批注整批发回给执行者（助手在副本里改，主仓库不动）。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { App as AntApp, Alert, Button, Collapse, Drawer, Empty, Input, Segmented, Spin, Tag, Tooltip } from 'antd';
import { BranchesOutlined, DeleteOutlined, FolderOpenOutlined, ReloadOutlined, SendOutlined } from '@ant-design/icons';
import type { Channel, DiffFile, DiffLine, DiffNote, TaskDiff, TaskWorktreeStatus } from '@shared/types';
import { api, errorText } from '../api';
import { useT } from '../i18n';

interface Props {
  open: boolean;
  channel: Channel;
  onClose: () => void;
}

interface Draft {
  repo: string;
  file: string;
  side: 'old' | 'new';
  line: number;
  lineText: string;
}

const statusLabel = (s: DiffFile['status']) =>
  s === 'added' ? '新增' : s === 'deleted' ? '删除' : s === 'renamed' ? '改名' : s === 'untracked' ? '新文件' : s === 'binary' ? '二进制' : '修改';

/** 一行改动；行号左右分开，批注按钮只有鼠标移上去才出现 */
function Line({
  repo,
  file,
  line,
  notes,
  onAdd,
}: {
  repo: string;
  file: string;
  line: DiffLine;
  notes: DiffNote[];
  onAdd: (d: Draft) => void;
}) {
  const t = useT();
  const side: 'old' | 'new' = line.kind === 'del' ? 'old' : 'new';
  const no = line.kind === 'del' ? line.oldLine : line.newLine;
  if (no === undefined) return null;
  return (
    <div className={`diff-row ${line.kind}`}>
      <span className="diff-no">{line.kind === 'del' ? line.oldLine ?? '' : ''}</span>
      <span className="diff-no">{line.kind === 'del' ? '' : line.newLine ?? ''}</span>
      <span className="diff-mark">{line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}</span>
      <span className="diff-text">{line.text || ' '}</span>
      <button
        type="button"
        className="diff-note-btn"
        onClick={() => onAdd({ repo, file, side, line: no, lineText: line.text })}
      >
        {t('diff.addNote')}
      </button>
      {notes.map((n) => (
        <div key={n.id} className="diff-note-inline">
          <Tag color={n.status === 'sent' ? 'default' : 'purple'} bordered={false}>
            {n.author}
            {n.status === 'sent' ? ` · ${t('diff.sent')}` : ''}
          </Tag>
          {n.body}
        </div>
      ))}
    </div>
  );
}

export function DiffPanel({ open, channel, onClose }: Props) {
  const t = useT();
  const { message } = AntApp.useApp();
  const [status, setStatus] = useState<TaskWorktreeStatus | null>(null);
  const [diffs, setDiffs] = useState<TaskDiff[]>([]);
  const [notes, setNotes] = useState<DiffNote[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'changes' | 'notes'>('changes');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [body, setBody] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const st = await api.call<TaskWorktreeStatus>('worktrees.list', channel.id);
      setStatus(st);
      if (st.items.length > 0) {
        const [d, n] = await Promise.all([
          api.call<TaskDiff[]>('tasks.diff', channel.id),
          api.call<DiffNote[]>('diff.notes.list', channel.id),
        ]);
        setDiffs(d);
        setNotes(n);
      } else {
        setDiffs([]);
        setNotes(await api.call<DiffNote[]>('diff.notes.list', channel.id));
      }
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [channel.id, message]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const openNotes = notes.filter((n) => n.status === 'open').length;
  const totals = useMemo(
    () => diffs.reduce((acc, d) => ({ add: acc.add + d.additions, del: acc.del + d.deletions, files: acc.files + d.files.length }), { add: 0, del: 0, files: 0 }),
    [diffs],
  );
  const noteIndex = useMemo(() => {
    const m = new Map<string, DiffNote[]>();
    for (const n of notes) {
      const key = `${n.file}:${n.side}:${n.line}`;
      const list = m.get(key) ?? [];
      list.push(n);
      m.set(key, list);
    }
    return m;
  }, [notes]);

  const ensure = async () => {
    setBusy(true);
    try {
      const st = await api.call<TaskWorktreeStatus>('worktrees.ensure', channel.id);
      setStatus(st);
      if (st.error) message.error(st.error);
      else if (st.items.length > 0) message.success(t('diff.created'));
      await load();
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      const st = await api.call<TaskWorktreeStatus>('worktrees.remove', channel.id);
      setStatus(st);
      if (st.error) message.error(st.error);
      else message.success(t('diff.removed'));
      await load();
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const saveNote = async () => {
    if (!draft) return;
    const text = body.trim();
    if (!text) return message.warning(t('diff.noteEmpty'));
    setBusy(true);
    try {
      setNotes(await api.call<DiffNote[]>('diff.notes.add', { taskId: channel.id, ...draft, body: text, author: '老板' }));
      setDraft(null);
      setBody('');
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const dropNote = async (id: string) => {
    try {
      setNotes(await api.call<DiffNote[]>('diff.notes.remove', id));
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const sendNotes = async () => {
    setBusy(true);
    try {
      const r = await api.call<{ sent: number }>('diff.notes.send', channel.id);
      message.success(t('diff.sendDone', { n: r.sent }));
      await load();
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const editor = draft && (
    <div className="diff-note-editor">
      <div className="muted">
        {draft.file}:{draft.line}（{draft.side === 'new' ? t('diff.sideNew') : t('diff.sideOld')}）
      </div>
      <Input.TextArea
        autoSize={{ minRows: 2, maxRows: 5 }}
        value={body}
        placeholder={t('diff.notePlaceholder')}
        onChange={(e) => setBody(e.target.value)}
        autoFocus
      />
      <div className="diff-note-editor-actions">
        <Button size="small" onClick={() => { setDraft(null); setBody(''); }}>{t('diff.cancel')}</Button>
        <Button size="small" type="primary" loading={busy} onClick={() => void saveNote()}>{t('diff.save')}</Button>
      </div>
    </div>
  );

  return (
    <Drawer open={open} onClose={onClose} width={920} title={t('diff.title')} className="diff-drawer">
      <div className="diff-toolbar">
        <Segmented
          size="small"
          value={tab}
          onChange={(v) => setTab(v as 'changes' | 'notes')}
          options={[
            { value: 'changes', label: `${t('diff.changes')}${diffs.length ? ` · ${totals.files}` : ''}` },
            { value: 'notes', label: `${t('diff.notes')}${notes.length ? ` · ${notes.length}` : ''}` },
          ]}
        />
        <div className="diff-toolbar-right">
          {(status?.items.length ?? 0) > 0 && (
            <span className="diff-stat">
              <span className="plus">+{totals.add}</span>
              <span className="minus">-{totals.del}</span>
            </span>
          )}
          <Tooltip title={t('diff.refresh')}>
            <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()} />
          </Tooltip>
          <Button size="small" icon={<BranchesOutlined />} loading={busy} onClick={() => void ensure()}>
            {(status?.items.length ?? 0) > 0 ? t('diff.rebuild') : t('diff.create')}
          </Button>
          {(status?.items.length ?? 0) > 0 && (
            <Button size="small" danger icon={<DeleteOutlined />} loading={busy} onClick={() => void remove()}>{t('diff.remove')}</Button>
          )}
        </div>
      </div>

      {(status?.items.length ?? 0) === 0 && !loading && (
        <Alert
          type="info"
          showIcon
          message={t('diff.noWorktree')}
          description={t('diff.emptyHint')}
          action={<Button size="small" type="primary" loading={busy} onClick={() => void ensure()}>{t('diff.create')}</Button>}
        />
      )}

      {(status?.skipped.length ?? 0) > 0 && (
        <Alert
          type="warning"
          showIcon
          className="diff-skipped"
          message={t('diff.skipped')}
          description={
            <ul>
              {status!.skipped.map((s) => (
                <li key={s.folder}>
                  <code>{s.folder}</code>：{s.reason}
                </li>
              ))}
            </ul>
          }
        />
      )}

      {(status?.items ?? []).map((w) => (
        <div key={w.path} className="diff-worktree">
          <Tag color="blue" bordered={false} icon={<BranchesOutlined />}>{w.branch}</Tag>
          <code className="diff-path">{w.path}</code>
          <Tooltip title={t('diff.openFolder')}>
            <Button
              size="small"
              type="text"
              icon={<FolderOpenOutlined />}
              onClick={() => {
                void api.revealPath(w.path).catch((e) => message.error(errorText(e)));
              }}
            />
          </Tooltip>
        </div>
      ))}

      {loading && <Spin />}

      {tab === 'changes' && !loading && (
        <div className="diff-body">
          {diffs.length === 0 && <Empty description={t('diff.noChanges')} />}
          {diffs.map((d) => (
            <div key={`${d.repo}${d.worktree}`} className="diff-repo">
              {d.error && <Alert type="error" showIcon message={d.error} />}
              {diffs.length > 1 && <div className="diff-repo-head">{d.repo}</div>}
              {d.files.map((f) => (
                <Collapse
                  key={f.path}
                  size="small"
                  className="diff-file"
                  defaultActiveKey={[f.path]}
                  items={[
                    {
                      key: f.path,
                      label: (
                        <span className="diff-file-head">
                          <span className="diff-file-path">{f.path}</span>
                          <span className="diff-file-status">{statusLabel(f.status)}</span>
                          <span className="plus">+{f.additions}</span>
                          <span className="minus">-{f.deletions}</span>
                          {f.truncated && <span className="muted">{t('diff.truncated')}</span>}
                        </span>
                      ),
                      children: (
                        <div className="diff-hunks">
                          {f.status === 'binary' && <div className="muted">{t('diff.binary')}</div>}
                          {f.hunks.map((h, hi) => (
                            <div key={`${h.header}-${hi}`} className="diff-hunk">
                              <div className="diff-hunk-head">{h.header}</div>
                              {h.lines.map((line, li) => (
                                <Line
                                  key={`${line.kind}-${line.oldLine ?? ''}-${line.newLine ?? ''}-${li}`}
                                  repo={d.repo}
                                  file={f.path}
                                  line={line}
                                  notes={noteIndex.get(`${f.path}:${line.kind === 'del' ? 'old' : 'new'}:${(line.kind === 'del' ? line.oldLine : line.newLine) ?? 0}`) ?? []}
                                  onAdd={(next) => { setDraft(next); setBody(''); }}
                                />
                              ))}
                            </div>
                          ))}
                          {draft && draft.file === f.path && editor}
                        </div>
                      ),
                    },
                  ]}
                />
              ))}
            </div>
          ))}
        </div>
      )}

      {tab === 'notes' && !loading && (
        <div className="diff-body">
          {notes.length === 0 && <Empty description={t('diff.noNotes')} />}
          {notes.map((n) => (
            <div key={n.id} className={`diff-note-item ${n.status === 'sent' ? 'sent' : ''}`}>
              <div className="diff-note-head">
                <code>{n.file}:{n.line}</code>
                <Tag bordered={false} color={n.status === 'sent' ? 'default' : 'purple'}>{n.status === 'sent' ? t('diff.sent') : t('diff.open')}</Tag>
                <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => void dropNote(n.id)} />
              </div>
              {n.lineText.trim() && <pre className="diff-note-code">{n.lineText}</pre>}
              <div className="diff-note-body">{n.body}</div>
            </div>
          ))}
          <div className="diff-send">
            <Button type="primary" icon={<SendOutlined />} disabled={openNotes === 0} loading={busy} onClick={() => void sendNotes()}>
              {t('diff.send', { n: openNotes })}
            </Button>
          </div>
        </div>
      )}
    </Drawer>
  );
}
