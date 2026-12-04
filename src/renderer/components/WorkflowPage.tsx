// 工作流画布：对标 OpenBot 的 Workflows 页。
// 工具：选择 / 平移 / 画笔 / 便签 / 形状 / 文本 / 搜索；左下缩放、适应、整理、小地图；右侧属性面板。
// 真能跑的节点：文本/提示词/LLM/输出/便签；智能体/图片/条件/审批运行时会明确报"未接入"。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as AntApp, Button, Dropdown, Empty, Input, Modal, Spin, Tooltip } from 'antd';
import {
  AimOutlined, ArrowLeftOutlined, BgColorsOutlined, BorderOutlined, DeleteOutlined, DownloadOutlined,
  ExpandOutlined, FontSizeOutlined, HighlightOutlined, MinusOutlined, NodeIndexOutlined, PlayCircleOutlined,
  PlusOutlined, SaveOutlined, SearchOutlined, SelectOutlined, DragOutlined, ZoomInOutlined, ZoomOutOutlined, FileTextOutlined,
} from '@ant-design/icons';
import type { Workflow, WorkflowNode, WorkflowNodeKind, WorkflowRun, WorkflowStroke, WorkflowTemplateRef } from '@shared/types';
import { api, errorText } from '../api';
import { useT } from '../i18n';

const NODE_W = 220;
const NODE_H = 92;
const CANVAS_W = 4000;
const CANVAS_H = 3000;
const INK = ['#ffffff', '#c9b8ff', '#f0c14b', '#4ade80', '#ff8f8f'];

type Tool = 'select' | 'pan' | 'draw' | 'note' | 'shape' | 'text';

const KIND_LABEL: Record<WorkflowNodeKind, string> = {
  trigger: '开始',
  prompt: '提示词',
  llm: 'LLM',
  agent: '智能体',
  image: '图片',
  condition: '条件',
  approval: '审批',
  output: '输出',
  note: '便签',
  text: '文本',
  shape: '形状',
};

const ADDABLE: WorkflowNodeKind[] = ['prompt', 'llm', 'text', 'output', 'note', 'shape', 'agent', 'image', 'condition', 'approval'];

interface Props {
  onBack: () => void;
}

export function WorkflowPage({ onBack }: Props) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [list, setList] = useState<Workflow[] | null>(null);
  const [templates, setTemplates] = useState<WorkflowTemplateRef[]>([]);
  const [wf, setWf] = useState<Workflow | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [ink, setInk] = useState(INK[0]);
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const [linking, setLinking] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [running, setRunning] = useState(false);
  const [run, setRun] = useState<WorkflowRun | null>(null);
  const [runOpen, setRunOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const pan = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const startRef = useRef({ x: 0, y: 0 });
  const drawing = useRef<WorkflowStroke | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);

  const nodes = wf?.nodes ?? [];
  const edges = wf?.edges ?? [];
  const strokes = wf?.strokes ?? [];
  const current = nodes.find((n) => n.id === selected) ?? null;

  const load = useCallback(async () => {
    try {
      const l = await api.call<Workflow[]>('workflows.list');
      setList(l);
      setWf((cur) => cur ?? l[0] ?? null);
    } catch (e) {
      message.error(errorText(e));
      setList([]);
    }
  }, [message]);

  useEffect(() => {
    void load();
    void api.call<WorkflowTemplateRef[]>('workflows.templates').then(setTemplates).catch(() => setTemplates([]));
  }, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLinking(null);
        setSearchOpen(false);
      }
      const el = document.activeElement;
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
      if (!typing && (e.key === 'Delete' || e.key === 'Backspace') && selected) {
        e.preventDefault();
        removeNode(selected);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  const fitView = useCallback(() => {
    const el = canvasRef.current;
    if (!el || nodes.length === 0) return;
    const w = el.clientWidth;
    const h = el.clientHeight;
    const minX = Math.min(...nodes.map((n) => n.x));
    const maxX = Math.max(...nodes.map((n) => n.x + NODE_W));
    const minY = Math.min(...nodes.map((n) => n.y));
    const maxY = Math.max(...nodes.map((n) => n.y + NODE_H));
    const pad = 60;
    const bw = Math.max(1, maxX - minX);
    const bh = Math.max(1, maxY - minY);
    const scale = Math.min(1, Math.max(0.3, Math.min((w - pad * 2) / bw, (h - pad * 2) / bh)));
    setView({ scale, x: -minX * scale + (w - bw * scale) / 2, y: -minY * scale + (h - bh * scale) / 2 });
  }, [nodes]);

  const wfId = wf?.id;
  useEffect(() => {
    const id = requestAnimationFrame(() => fitView());
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wfId]);

  const toWorld = (clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    const left = rect?.left ?? 0;
    const top = rect?.top ?? 0;
    return { x: (clientX - left - view.x) / view.scale, y: (clientY - top - view.y) / view.scale };
  };

  const create = async () => {
    try {
      const w = await api.call<Workflow>('workflows.create', {
        title: t('wf.untitled'),
        nodes: [{ id: 'n-start', kind: 'trigger', x: 120, y: 160, title: '开始', fields: {} }],
        edges: [],
        strokes: [],
      });
      await load();
      setWf(w);
      setDirty(false);
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const instantiate = async (pluginId: string, index: number) => {
    try {
      const w = await api.call<Workflow>('workflows.instantiate', pluginId, index);
      await load();
      setWf(w);
      setSelected(null);
      setDirty(false);
      message.success(t('wf.instantiated'));
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const save = async () => {
    if (!wf) return;
    try {
      const w = await api.call<Workflow>('workflows.save', wf.id, { title: wf.title, nodes: wf.nodes, edges: wf.edges, strokes: wf.strokes });
      setWf(w);
      setDirty(false);
      message.success(t('wf.saved'));
      await load();
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const del = async () => {
    if (!wf) return;
    try {
      const l = await api.call<Workflow[]>('workflows.delete', wf.id);
      setList(l);
      setWf(l[0] ?? null);
      setSelected(null);
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const doRun = async () => {
    if (!wf) return;
    if (dirty) return message.warning(t('wf.saveFirst'));
    setRunning(true);
    try {
      const r = await api.call<WorkflowRun>('workflows.run', wf.id);
      setRun(r);
      setRunOpen(true);
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setRunning(false);
    }
  };

  const addNodeAt = (kind: WorkflowNodeKind, x: number, y: number) => {
    if (!wf) return;
    const id = `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const node: WorkflowNode = {
      id,
      kind,
      x: Math.round(x),
      y: Math.round(y),
      title: KIND_LABEL[kind],
      fields:
        kind === 'output'
          ? { path: 'result.txt' }
          : kind === 'shape'
            ? { shape: 'rect', color: '#8b6cf6' }
            : kind === 'note'
              ? { color: '#f0c14b' }
              : {},
    };
    setWf({ ...wf, nodes: [...wf.nodes, node] });
    setSelected(id);
    setDirty(true);
  };

  const patchNode = (id: string, patch: Partial<WorkflowNode>) => {
    if (!wf) return;
    setWf({ ...wf, nodes: wf.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) });
    setDirty(true);
  };

  const removeNode = (id: string) => {
    if (!wf) return;
    setWf({ ...wf, nodes: wf.nodes.filter((n) => n.id !== id), edges: wf.edges.filter((e) => e.from !== id && e.to !== id) });
    setSelected(null);
    setDirty(true);
  };

  const connect = (from: string, to: string) => {
    if (!wf || from === to) return;
    if (wf.edges.some((e) => e.from === from && e.to === to)) return;
    setWf({ ...wf, edges: [...wf.edges, { id: `e-${from}-${to}`, from, to }] });
    setDirty(true);
  };

  /** 整理：按拓扑层级分层排布 */
  const tidy = () => {
    if (!wf || wf.nodes.length === 0) return;
    const indeg = new Map<string, number>();
    const next = new Map<string, string[]>();
    wf.nodes.forEach((n) => {
      indeg.set(n.id, 0);
      next.set(n.id, []);
    });
    wf.edges.forEach((e) => {
      indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
      next.get(e.from)?.push(e.to);
    });
    const level = new Map<string, number>();
    const queue = wf.nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id);
    queue.forEach((id) => level.set(id, 0));
    const visit = [...queue];
    while (visit.length) {
      const id = visit.shift()!;
      for (const to of next.get(id) ?? []) {
        const l = Math.max(level.get(to) ?? 0, (level.get(id) ?? 0) + 1);
        level.set(to, l);
        if (!visit.includes(to)) visit.push(to);
      }
    }
    const byLevel = new Map<number, string[]>();
    wf.nodes.forEach((n) => {
      const l = level.get(n.id) ?? 0;
      byLevel.set(l, [...(byLevel.get(l) ?? []), n.id]);
    });
    const pos = new Map<string, { x: number; y: number }>();
    [...byLevel.entries()].sort((a, b) => a[0] - b[0]).forEach(([l, ids]) => {
      ids.forEach((id, i) => {
        pos.set(id, { x: 80 + l * 280, y: 80 + i * 140 });
      });
    });
    setWf({ ...wf, nodes: wf.nodes.map((n) => ({ ...n, ...(pos.get(n.id) ?? {}) })) });
    setDirty(true);
    setTimeout(fitView, 60);
  };

  // ===== 画布交互 =====
  const onMouseDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('.wf-node')) return;
    const w = toWorld(e.clientX, e.clientY);
    if (tool === 'draw') {
      drawing.current = { color: ink, width: 3, points: [[Math.round(w.x), Math.round(w.y)]] };
      setDirty(true);
      return;
    }
    if (tool === 'note') return addNodeAt('note', w.x, w.y);
    if (tool === 'text') return addNodeAt('text', w.x, w.y);
    if (tool === 'shape') return addNodeAt('shape', w.x, w.y);
    pan.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    setSelected(null);
  };

  const onMouseMove = (e: React.MouseEvent) => {
    if (drawing.current) {
      const w = toWorld(e.clientX, e.clientY);
      const pts = drawing.current.points;
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(last[0] - w.x, last[1] - w.y) > 2) {
        pts.push([Math.round(w.x), Math.round(w.y)]);
        setWf((cur) => (cur ? { ...cur, strokes: [...cur.strokes, drawing.current!] } : cur));
      }
      return;
    }
    if (drag.current) {
      const d = drag.current;
      patchNode(d.id, {
        x: Math.round(d.dx + (e.clientX - startRef.current.x) / view.scale),
        y: Math.round(d.dy + (e.clientY - startRef.current.y) / view.scale),
      });
      return;
    }
    if (pan.current) {
      setView((v) => ({ ...v, x: pan.current!.vx + (e.clientX - pan.current!.x), y: pan.current!.vy + (e.clientY - pan.current!.y) }));
    }
  };

  const endDrag = () => {
    drawing.current = null;
    drag.current = null;
    pan.current = null;
  };

  const onNodeDown = (e: React.MouseEvent, n: WorkflowNode) => {
    e.stopPropagation();
    if (linking && linking !== n.id) {
      connect(linking, n.id);
      setLinking(null);
      return;
    }
    setSelected(n.id);
    if (tool === 'pan') {
      pan.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
      return;
    }
    startRef.current = { x: e.clientX, y: e.clientY };
    drag.current = { id: n.id, dx: n.x, dy: n.y };
  };

  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const searchHits = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return nodes.filter((n) => `${n.title ?? ''} ${Object.values(n.fields ?? {}).join(' ')}`.toLowerCase().includes(q)).slice(0, 12);
  }, [search, nodes]);

  const focusNode = (id: string) => {
    const n = nodeById.get(id);
    const el = canvasRef.current;
    if (!n || !el) return;
    setSelected(id);
    setView({ scale: 1, x: el.clientWidth / 2 - n.x - NODE_W / 2, y: el.clientHeight / 2 - n.y - NODE_H / 2 });
    setSearchOpen(false);
    setSearch('');
  };

  const minimapScale = 0.045;

  return (
    <section className="main wf-page">
      <div className="chat-head">
        <button className="crumb-back" onClick={onBack}><ArrowLeftOutlined /> {t('wf.back')}</button>
        <Dropdown
          trigger={['click']}
          menu={{
            items: (list ?? []).map((w) => ({ key: w.id, label: w.title })),
            onClick: ({ key }) => { const w = list?.find((x) => x.id === key) ?? null; setWf(w); setSelected(null); setDirty(false); },
          }}
        >
          <Button size="small">{wf?.title ?? t('wf.none')}</Button>
        </Dropdown>
        <Input
          size="small"
          style={{ width: 190 }}
          value={wf?.title ?? ''}
          placeholder={t('wf.title')}
          disabled={!wf}
          onChange={(e) => { if (wf) { setWf({ ...wf, title: e.target.value }); setDirty(true); } }}
        />
        <div className="right">
          {templates.length > 0 && (
            <Dropdown
              trigger={['click']}
              menu={{
                items: templates.map((tpl) => ({ key: `${tpl.pluginId}:${tpl.index}`, label: `${tpl.title}（${tpl.pluginName} · ${tpl.nodeCount} 个节点）` })),
                onClick: ({ key }) => {
                  const [pid, idx] = key.split(':');
                  void instantiate(pid, Number(idx));
                },
              }}
            >
              <Button size="small" icon={<DownloadOutlined />}>{t('wf.fromPlugin')}</Button>
            </Dropdown>
          )}
          <Button size="small" icon={<PlusOutlined />} onClick={() => void create()}>{t('wf.new')}</Button>
          <Button size="small" icon={<SaveOutlined />} disabled={!wf || !dirty} onClick={() => void save()}>{t('wf.save')}</Button>
          <Button size="small" icon={<DeleteOutlined />} danger disabled={!wf} onClick={() => void del()}>{t('wf.delete')}</Button>
          <Button size="small" type="primary" icon={<PlayCircleOutlined />} loading={running} disabled={!wf} onClick={() => void doRun()}>{t('wf.run')}</Button>
        </div>
      </div>

      <div className="wf-body">
        <div
          ref={canvasRef}
          className={`wf-canvas tool-${tool} ${linking ? 'linking' : ''}`}
          onMouseDown={onMouseDown}
          onMouseMove={onMouseMove}
          onMouseUp={endDrag}
          onMouseLeave={endDrag}
          onWheel={(e) => {
            if (!e.ctrlKey) return;
            const next = Math.min(2, Math.max(0.3, view.scale - e.deltaY * 0.001));
            setView((v) => ({ ...v, scale: next }));
          }}
        >
          <div className="wf-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, width: CANVAS_W, height: CANVAS_H }}>
            <svg className="wf-edges" width={CANVAS_W} height={CANVAS_H}>
              {edges.map((e) => {
                const a = nodeById.get(e.from);
                const b = nodeById.get(e.to);
                if (!a || !b) return null;
                const x1 = a.x + NODE_W;
                const y1 = a.y + NODE_H / 2;
                const x2 = b.x;
                const y2 = b.y + NODE_H / 2;
                const mid = Math.max(40, Math.abs(x2 - x1) / 2);
                return <path key={e.id} d={`M ${x1} ${y1} C ${x1 + mid} ${y1}, ${x2 - mid} ${y2}, ${x2} ${y2}`} className="wf-edge" />;
              })}
              {strokes.map((s, i) => (
                <polyline
                  key={i}
                  points={s.points.map((p) => p.join(',')).join(' ')}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={s.width}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={0.9}
                />
              ))}
            </svg>

            {nodes.map((n) => (
              <div
                key={n.id}
                className={`wf-node ${selected === n.id ? 'on' : ''} ${n.kind}`}
                style={{
                  left: n.x,
                  top: n.y,
                  width: NODE_W,
                  minHeight: NODE_H,
                  ...(n.kind === 'shape'
                    ? { background: 'transparent', border: 0, boxShadow: 'none', borderRadius: n.fields.shape === 'ellipse' ? '50%' : 12, outline: `3px solid ${n.fields.color || '#8b6cf6'}`, outlineOffset: -3 }
                    : {}),
                  ...(n.kind === 'note' ? { background: n.fields.color || '#f0c14b', color: '#2b2b33', borderColor: 'transparent' } : {}),
                }}
                onMouseDown={(e) => onNodeDown(e, n)}
              >
                {n.kind === 'shape' ? (
                  <div className="wf-shape-label" style={{ color: n.fields.color || '#8b6cf6' }}>{n.title}</div>
                ) : (
                  <>
                    <div className="wf-node-head">
                      <span className="wf-kind">{KIND_LABEL[n.kind]}</span>
                      <span className="wf-node-title">{n.title || ''}</span>
                    </div>
                    <div className="wf-node-body">{preview(n)}</div>
                  </>
                )}
                <span className="wf-port out" title={t('wf.link')} onMouseDown={(e) => { e.stopPropagation(); setLinking(n.id); }} />
                <span className="wf-port in" />
              </div>
            ))}
          </div>

          {searchOpen && (
            <div className="wf-search" onMouseDown={(e) => e.stopPropagation()}>
              <Input
                autoFocus
                size="small"
                prefix={<SearchOutlined />}
                placeholder={t('wf.searchNode')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onPressEnter={() => searchHits[0] && focusNode(searchHits[0].id)}
              />
              {searchHits.length > 0 && (
                <div className="wf-search-list">
                  {searchHits.map((n) => (
                    <button key={n.id} onClick={() => focusNode(n.id)}>
                      <span className="wf-kind">{KIND_LABEL[n.kind]}</span>
                      <span>{n.title || n.id}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {wf === null && (
            <div className="wf-empty">
              <Empty description={t('wf.none')} image={Empty.PRESENTED_IMAGE_SIMPLE} />
              <Button type="primary" onClick={() => void create()}>{t('wf.create')}</Button>
            </div>
          )}

          {nodes.length > 0 && (
            <div className="wf-minimap" onMouseDown={(e) => e.stopPropagation()}>
              <svg width={180} height={110}>
                <rect x={0} y={0} width={180} height={110} fill="rgba(255,255,255,.03)" />
                {nodes.map((n) => (
                  <rect
                    key={n.id}
                    x={n.x * minimapScale}
                    y={n.y * minimapScale}
                    width={NODE_W * minimapScale}
                    height={NODE_H * minimapScale}
                    rx={2}
                    fill={selected === n.id ? 'rgba(139,108,246,.9)' : 'rgba(255,255,255,.35)'}
                  />
                ))}
                <rect
                  x={-view.x / view.scale * minimapScale}
                  y={-view.y / view.scale * minimapScale}
                  width={(canvasRef.current?.clientWidth ?? 0) / view.scale * minimapScale}
                  height={(canvasRef.current?.clientHeight ?? 0) / view.scale * minimapScale}
                  fill="rgba(139,108,246,.12)"
                  stroke="rgba(139,108,246,.6)"
                />
              </svg>
            </div>
          )}
        </div>

        <aside className="wf-inspector">
          {current ? (
            <>
              <div className="wf-insp-head">
                <span>{KIND_LABEL[current.kind]}</span>
                <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => removeNode(current.id)} />
              </div>
              <label className="field-label">{t('wf.nodeTitle')}</label>
              <Input value={current.title ?? ''} onChange={(e) => patchNode(current.id, { title: e.target.value })} />
              {current.kind === 'output' ? (
                <>
                  <label className="field-label" style={{ marginTop: 12 }}>{t('wf.outputPath')}</label>
                  <Input value={current.fields.path ?? ''} placeholder="result.txt 或 D:\out\result.md" onChange={(e) => patchNode(current.id, { fields: { ...current.fields, path: e.target.value } })} />
                  <p className="field-hint">{t('wf.outputHint')}</p>
                </>
              ) : current.kind === 'llm' ? (
                <>
                  <label className="field-label" style={{ marginTop: 12 }}>{t('wf.prompt')}</label>
                  <Input.TextArea value={current.fields.prompt ?? ''} autoSize={{ minRows: 6, maxRows: 14 }} onChange={(e) => patchNode(current.id, { fields: { ...current.fields, prompt: e.target.value } })} />
                  <p className="field-hint">{t('wf.llmHint')}</p>
                </>
              ) : current.kind === 'shape' ? (
                <>
                  <label className="field-label" style={{ marginTop: 12 }}>{t('wf.shapeKind')}</label>
                  <Button size="small" onClick={() => patchNode(current.id, { fields: { ...current.fields, shape: current.fields.shape === 'ellipse' ? 'rect' : 'ellipse' } })}>
                    {current.fields.shape === 'ellipse' ? t('wf.ellipse') : t('wf.rect')}
                  </Button>
                  <div className="wf-ink-row">
                    {INK.map((c) => (
                      <button key={c} className={`wf-ink ${current.fields.color === c ? 'on' : ''}`} style={{ background: c }} onClick={() => patchNode(current.id, { fields: { ...current.fields, color: c } })} />
                    ))}
                  </div>
                </>
              ) : current.kind === 'trigger' ? (
                <p className="field-hint" style={{ marginTop: 10 }}>{t('wf.triggerHint')}</p>
              ) : current.kind === 'agent' || current.kind === 'image' || current.kind === 'condition' || current.kind === 'approval' ? (
                <p className="field-hint" style={{ marginTop: 10 }}>{t('wf.notWired', { kind: KIND_LABEL[current.kind] })}</p>
              ) : (
                <>
                  <label className="field-label" style={{ marginTop: 12 }}>{current.kind === 'note' ? t('wf.note') : t('wf.text')}</label>
                  <Input.TextArea value={current.fields.text ?? ''} autoSize={{ minRows: 6, maxRows: 14 }} onChange={(e) => patchNode(current.id, { fields: { ...current.fields, text: e.target.value } })} />
                  {current.kind === 'prompt' && <p className="field-hint">{t('wf.promptHint')}</p>}
                  {current.kind === 'note' && (
                    <div className="wf-ink-row">
                      {['#f0c14b', '#4ade80', '#c9b8ff', '#ff9b9b'].map((c) => (
                        <button key={c} className={`wf-ink ${current.fields.color === c ? 'on' : ''}`} style={{ background: c }} onClick={() => patchNode(current.id, { fields: { ...current.fields, color: c } })} />
                      ))}
                    </div>
                  )}
                </>
              )}
              <div className="wf-insp-foot">
                <Button size="small" icon={<NodeIndexOutlined />} onClick={() => setLinking(current.id)}>{t('wf.linkFrom')}</Button>
              </div>
            </>
          ) : (
            <div className="wf-insp-empty">{t('wf.selectNode')}</div>
          )}
        </aside>
      </div>

      <div className="wf-toolbar">
        <div className="wf-tool-group">
          <Tooltip title={t('wf.zoomOut')}><Button size="small" icon={<ZoomOutOutlined />} onClick={() => setView((v) => ({ ...v, scale: Math.max(0.3, v.scale - 0.1) }))} /></Tooltip>
          <span className="wf-zoom">{Math.round(view.scale * 100)}%</span>
          <Tooltip title={t('wf.zoomIn')}><Button size="small" icon={<ZoomInOutlined />} onClick={() => setView((v) => ({ ...v, scale: Math.min(2, v.scale + 0.1) }))} /></Tooltip>
          <span className="wf-tool-sep" />
          <Tooltip title={t('wf.fit')}><Button size="small" icon={<ExpandOutlined />} onClick={fitView} /></Tooltip>
          <Tooltip title={t('wf.tidy')}><Button size="small" icon={<AimOutlined />} onClick={tidy} disabled={!wf} /></Tooltip>
        </div>

        <div className="wf-tool-group center">
          <Tooltip title={t('wf.toolSelect')}><Button size="small" type={tool === 'select' ? 'primary' : 'text'} icon={<SelectOutlined />} onClick={() => setTool('select')} /></Tooltip>
          <Tooltip title={t('wf.toolPan')}><Button size="small" type={tool === 'pan' ? 'primary' : 'text'} icon={<DragOutlined />} onClick={() => setTool('pan')} /></Tooltip>
          <span className="wf-tool-sep" />
          <Tooltip title={t('wf.toolDraw')}><Button size="small" type={tool === 'draw' ? 'primary' : 'text'} icon={<HighlightOutlined />} onClick={() => setTool('draw')} /></Tooltip>
          <Tooltip title={t('wf.toolNote')}><Button size="small" type={tool === 'note' ? 'primary' : 'text'} icon={<FileTextOutlined />} onClick={() => setTool('note')} /></Tooltip>
          <Tooltip title={t('wf.toolShape')}><Button size="small" type={tool === 'shape' ? 'primary' : 'text'} icon={<BorderOutlined />} onClick={() => setTool('shape')} /></Tooltip>
          <Tooltip title={t('wf.toolText')}><Button size="small" type={tool === 'text' ? 'primary' : 'text'} icon={<FontSizeOutlined />} onClick={() => setTool('text')} /></Tooltip>
          <Tooltip title={t('wf.search')}><Button size="small" type="text" icon={<SearchOutlined />} onClick={() => setSearchOpen((v) => !v)} /></Tooltip>
          {tool === 'draw' && (
            <span className="wf-ink-picker">
              <BgColorsOutlined className="muted" />
              {INK.map((c) => (
                <button key={c} className={`wf-ink ${ink === c ? 'on' : ''}`} style={{ background: c }} onClick={() => setInk(c)} />
              ))}
            </span>
          )}
        </div>

        <div className="wf-tool-group right">
          <Dropdown
            menu={{ items: ADDABLE.map((k) => ({ key: k, label: KIND_LABEL[k] })), onClick: ({ key }) => addNodeAt(key as WorkflowNodeKind, (240 - view.x) / view.scale, (200 - view.y) / view.scale) }}
            trigger={['click']}
          >
            <Button size="small" icon={<PlusOutlined />} disabled={!wf}>{t('wf.addNode')}</Button>
          </Dropdown>
          <span className="muted">{t('wf.nodes', { n: nodes.length })} · {t('wf.edges', { n: edges.length })}</span>
          <span className="muted">{dirty ? t('wf.unsaved') : t('wf.savedState')}</span>
        </div>
      </div>

      <Modal
        open={runOpen}
        onCancel={() => setRunOpen(false)}
        footer={null}
        width={760}
        title={run ? `${t('wf.runTitle')} · ${run.status === 'completed' ? t('wf.done') : t('wf.failed')}` : t('wf.runTitle')}
      >
        {running ? <Spin /> : run ? (
          <div className="wf-run">
            {run.steps.map((s, i) => (
              <div key={`${s.nodeId}-${i}`} className={`wf-run-step ${s.status}`}>
                <div className="wf-run-head">
                  <span className="wf-kind">{KIND_LABEL[s.kind as WorkflowNodeKind] ?? s.kind}</span>
                  <span className="wf-run-title">{s.title}</span>
                  <span className="muted">{s.ms}ms</span>
                </div>
                {s.error ? <div className="wf-run-err">{s.error}</div> : <pre className="wf-run-out">{s.output}</pre>}
              </div>
            ))}
            {run.error && <div className="wf-run-err">{run.error}</div>}
          </div>
        ) : null}
      </Modal>
    </section>
  );
}

function preview(n: WorkflowNode): string {
  const f = n.fields ?? {};
  if (n.kind === 'output') return f.path || '（未填目标文件）';
  if (n.kind === 'llm') return f.prompt || '（未填提示词）';
  if (n.kind === 'trigger') return '从这里开始';
  if (n.kind === 'shape') return '';
  return f.text || '（空）';
}