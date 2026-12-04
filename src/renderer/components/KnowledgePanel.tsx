// 知识库面板：每个助手一份，自己写的（knowledge_write）+ 你手动补的，都在这。
import { useCallback, useEffect, useState } from 'react';
import { App as AntApp, Button, Input, Modal } from 'antd';
import { DeleteOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import type { KbEntry } from '@shared/types';
import { api, errorText } from '../api';
import { useT } from '../i18n';

export function KnowledgePanel({ agentId, agentName }: { agentId: string | null; agentName?: string }) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [items, setItems] = useState<KbEntry[]>([]);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [tags, setTags] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!agentId) return;
    try {
      setItems(await api.call<KbEntry[]>('kb.list', agentId));
      setErr(null);
    } catch (e) {
      setErr(errorText(e));
      message.error(errorText(e));
    }
  }, [agentId, message]);

  useEffect(() => { void load(); }, [load]);

  const filtered = q.trim()
    ? items.filter((e) => `${e.title} ${e.body} ${e.tags.join(' ')}`.toLowerCase().includes(q.trim().toLowerCase()))
    : items;

  const add = async () => {
    if (!agentId || !title.trim() || !body.trim()) return;
    try {
      await api.call('kb.write', agentId, { title: title.trim(), body: body.trim(), tags });
      setOpen(false);
      setTitle('');
      setBody('');
      setTags('');
      await load();
      message.success('已写进这个助手的知识库');
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const remove = async (id: string) => {
    if (!agentId) return;
    try {
      await api.call('kb.remove', agentId, id);
      await load();
    } catch (e) {
      message.error(errorText(e));
    }
  };

  if (!agentId) return <div className="muted">{t('app.select')}</div>;

  return (
    <div className="kb">
      <div className="kb-head">
        <Input size="small" allowClear prefix={<SearchOutlined />} placeholder="在知识库里找" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button size="small" icon={<PlusOutlined />} onClick={() => setOpen(true)}>添加</Button>
      </div>
      <div className="kb-hint">{agentName ? `${agentName} 的知识库` : '知识库'}：{items.length} 条，别的助手看不到。</div>
      {err && <div className="kb-err">读取出错：{err}</div>}
      <div className="kb-list">
        {filtered.length === 0 && <div className="muted" style={{ padding: '10px 0' }}>{q ? '没找到匹配的' : '还是空的。你可以自己加，也可以让它自己记（它每学到一条就会写进来）。'}</div>}
        {filtered.map((e) => (
          <div key={e.id} className="kb-item">
            <button className="kb-title" onClick={() => setExpanded(expanded === e.id ? null : e.id)}>
              <span>{e.title}</span>
              <span className="kb-meta">{e.updatedAt.slice(0, 10)} · 命中 {e.hits}</span>
            </button>
            {expanded === e.id && (
              <>
                <div className="kb-body">{e.body}</div>
                {e.tags.length > 0 && <div className="kb-tags">{e.tags.map((x) => <span key={x}>#{x}</span>)}</div>}
                <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => void remove(e.id)}>删除</Button>
              </>
            )}
          </div>
        ))}
      </div>

      <Modal open={open} onCancel={() => setOpen(false)} footer={null} title="往这个助手的知识库加一条" width={560}>
        <div className="kb-form">
          <Input placeholder="标题（一句话说清这是什么）" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
          <Input.TextArea rows={6} placeholder="正文：做法、口径、注意事项，最好带上依据" value={body} onChange={(e) => setBody(e.target.value)} />
          <Input placeholder="标签，逗号分隔（可不填）" value={tags} onChange={(e) => setTags(e.target.value)} />
          <Button type="primary" onClick={() => void add()} disabled={!title.trim() || !body.trim()}>写进去</Button>
        </div>
      </Modal>
    </div>
  );
}