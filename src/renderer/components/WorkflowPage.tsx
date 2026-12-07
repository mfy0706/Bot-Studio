// 工作流画布（节点模型对齐 Dify）：
//   节点库分类：输入输出 / 模型 / 逻辑 / 数据 / 画布；连线带分支端口（sourceHandle）。
//   执行：变量池 + {{#节点id.变量#}} 渲染；条件分支只走命中的那条，其余标 skipped。
//   调试：运行面板可填开始节点变量，逐个节点看输入、输出、耗时与失败原因。
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { App as AntApp, Button, Dropdown, Empty, Input, InputNumber, Modal, Select, Spin, Tooltip } from 'antd';
import {
  AimOutlined, ArrowLeftOutlined, AuditOutlined, BgColorsOutlined, BorderOutlined, BranchesOutlined,
  CloseOutlined, CodeOutlined, DatabaseOutlined, DeleteOutlined, DownloadOutlined, DragOutlined, EditOutlined,
  ExpandOutlined, ExportOutlined, FileTextOutlined, FontSizeOutlined, HighlightOutlined, MergeCellsOutlined,
  NodeIndexOutlined, PlayCircleOutlined, PlusOutlined, RobotOutlined, SaveOutlined, SearchOutlined,
  SelectOutlined, ZoomInOutlined, ZoomOutOutlined,
} from '@ant-design/icons';
import type {
  AgentView, Workflow, WorkflowBranch, WorkflowCondition, WorkflowConditionOp, WorkflowEdge, WorkflowNode,
  WorkflowNodeData, WorkflowNodeKind, WorkflowRun, WorkflowStroke, WorkflowTemplateRef, WorkflowValueType, WorkflowVariable,
} from '@shared/types';
import { api, errorText } from '../api';
import { getLocale, useT } from '../i18n';

const NODE_W = 230;
const NODE_H = 88;
const CANVAS_W = 4000;
const CANVAS_H = 3000;
const INK = ['#ffffff', '#c9b8ff', '#f0c14b', '#4ade80', '#ff8f8f'];

/** 只用于界面文案：新加的节点面板没进 i18n 字典，按当前语言取一句 */
const tr = (zh: string, en: string): string => (getLocale() === 'zh-CN' ? zh : en);

type Tool = 'select' | 'pan' | 'draw' | 'note' | 'shape' | 'text';

const KIND_META: Record<WorkflowNodeKind, { zh: string; en: string; icon: ReactNode }> = {
  start: { zh: '开始', en: 'Start', icon: <PlayCircleOutlined /> },
  llm: { zh: '大模型', en: 'LLM', icon: <RobotOutlined /> },
  code: { zh: '代码', en: 'Code', icon: <CodeOutlined /> },
  'if-else': { zh: '条件分支', en: 'If / Else', icon: <BranchesOutlined /> },
  template: { zh: '模板转换', en: 'Template', icon: <FileTextOutlined /> },
  'variable-aggregator': { zh: '变量聚合', en: 'Aggregator', icon: <MergeCellsOutlined /> },
  'human-input': { zh: '人工确认', en: 'Human input', icon: <AuditOutlined /> },
  'knowledge-retrieval': { zh: '知识检索', en: 'Knowledge', icon: <DatabaseOutlined /> },
  end: { zh: '结束', en: 'End', icon: <ExportOutlined /> },
  note: { zh: '便签', en: 'Note', icon: <EditOutlined /> },
  text: { zh: '文本', en: 'Text', icon: <FontSizeOutlined /> },
  shape: { zh: '形状', en: 'Shape', icon: <BorderOutlined /> },
};

const PALETTE: Array<{ zh: string; en: string; kinds: WorkflowNodeKind[] }> = [
  { zh: '输入与输出', en: 'Input / Output', kinds: ['start', 'end', 'human-input'] },
  { zh: '模型', en: 'Model', kinds: ['llm'] },
  { zh: '逻辑', en: 'Logic', kinds: ['if-else', 'code'] },
  { zh: '数据', en: 'Data', kinds: ['template', 'variable-aggregator', 'knowledge-retrieval'] },
  { zh: '画布', en: 'Canvas', kinds: ['note', 'text', 'shape'] },
];

const RUNNABLE = new Set<WorkflowNodeKind>([
  'start', 'llm', 'code', 'if-else', 'template', 'variable-aggregator', 'human-input', 'knowledge-retrieval', 'end',
]);

const OPS: Array<{ value: WorkflowConditionOp; zh: string; en: string }> = [
  { value: 'eq', zh: '等于', en: 'equals' },
  { value: 'neq', zh: '不等于', en: 'not equals' },
  { value: 'contains', zh: '包含', en: 'contains' },
  { value: 'not-contains', zh: '不包含', en: 'not contains' },
  { value: 'starts-with', zh: '开头是', en: 'starts with' },
  { value: 'ends-with', zh: '结尾是', en: 'ends with' },
  { value: 'empty', zh: '为空', en: 'is empty' },
  { value: 'not-empty', zh: '不为空', en: 'not empty' },
  { value: 'gt', zh: '大于', en: '>' },
  { value: 'gte', zh: '大于等于', en: '>=' },
  { value: 'lt', zh: '小于', en: '<' },
  { value: 'lte', zh: '小于等于', en: '<=' },
  { value: 'is', zh: '是', en: 'is' },
  { value: 'is-not', zh: '不是', en: 'is not' },
];

const VALUE_TYPES: Array<{ value: WorkflowValueType; label: string }> = [
  { value: 'string', label: 'string' },
  { value: 'number', label: 'number' },
  { value: 'boolean', label: 'boolean' },
  { value: 'object', label: 'object' },
  { value: 'array', label: 'array' },
];

function kindLabel(kind: WorkflowNodeKind): string {
  return tr(KIND_META[kind].zh, KIND_META[kind].en);
}

/** 节点对外提供的变量名（写引用时用） */
function outputsOf(n: WorkflowNode): string[] {
  switch (n.kind) {
    case 'start':
      return (n.data.inputs ?? []).map((v) => v.name).filter(Boolean);
    case 'llm':
    case 'template':
    case 'variable-aggregator':
    case 'human-input':
    case 'knowledge-retrieval':
      return ['text'];
    case 'code':
      return (n.data.codeOutputs ?? []).map((v) => v.name).filter(Boolean);
    case 'if-else':
      return ['result'];
    case 'end':
      return (n.data.endOutputs ?? []).map((o) => o.name).filter(Boolean);
    default:
      return [];
  }
}

/** 分支节点的出口：每个分支一个端口，最后兜底 else */
function handlesOf(n: WorkflowNode): Array<{ id?: string; label: string }> {
  if (n.kind !== 'if-else') return [{ label: '' }];
  const branches = (n.data.branches ?? []).filter((b) => b.id);
  return [
    ...branches.map((b) => ({ id: b.id, label: b.label || b.id })),
    { id: 'else', label: tr('否则', 'Else') },
  ];
}

function branchPortY(n: WorkflowNode, index: number, total: number): number {
  if (total <= 1) return n.y + NODE_H / 2;
  const top = n.y + 30;
  const gap = Math.min(26, (NODE_H - 34) / Math.max(1, total - 1));
  return top + index * gap;
}

function defaultData(kind: WorkflowNodeKind): WorkflowNodeData {
  switch (kind) {
    case 'start':
      return { inputs: [{ name: 'query', type: 'string', label: tr('输入', 'Input'), required: true }] };
    case 'llm':
      return { prompt: '', system: '', temperature: 0.7, timeoutSec: 180 };
    case 'code':
      return {
        code: 'return { result: inputs.value };',
        codeInputs: [{ name: 'value', source: '' }],
        codeOutputs: [{ name: 'result', type: 'string' }],
        timeoutSec: 15,
      };
    case 'if-else':
      return { branches: [{ id: 'b1', label: tr('条件 1', 'Case 1'), logic: 'and', conditions: [{ left: '', op: 'contains', right: '' }] }] };
    case 'template':
      return { template: '' };
    case 'variable-aggregator':
      return { aggregate: [], separator: '\n\n' };
    case 'human-input':
      return { ask: tr('请确认是否继续', 'Confirm to continue?'), formType: 'approve' };
    case 'knowledge-retrieval':
      return { query: '', topK: 5 };
    case 'end':
      return { endOutputs: [{ name: 'result', value: '' }], path: '' };
    case 'note':
      return { text: '', color: '#f0c14b' };
    case 'text':
      return { text: '' };
    case 'shape':
      return { shape: 'rect', color: '#8b6cf6' };
  }
}

function preview(n: WorkflowNode): string {
  const d = n.data ?? {};
  switch (n.kind) {
    case 'start':
      return (d.inputs ?? []).map((v) => v.name).join('、') || tr('（没有输入变量）', '(no inputs)');
    case 'llm':
      return d.prompt || tr('（未填提示词）', '(no prompt)');
    case 'code':
      return (d.code ?? '').split('\n')[0] || tr('（未填代码）', '(no code)');
    case 'if-else': {
      const b = d.branches ?? [];
      return b.length ? b.map((x) => x.label || x.id).join(' / ') : tr('（没有条件）', '(no conditions)');
    }
    case 'template':
      return d.template || tr('（未填模板）', '(no template)');
    case 'variable-aggregator':
      return `${(d.aggregate ?? []).length} ${tr('个变量', 'variables')}`;
    case 'human-input':
      return d.ask || tr('（未填问题）', '(no question)');
    case 'knowledge-retrieval':
      return d.query || tr('（未填检索词）', '(no query)');
    case 'end':
      return (d.endOutputs ?? []).map((o) => o.name).join('、') + (d.path ? ` → ${d.path}` : '');
    default:
      return d.text || '';
  }
}

interface Props {
  onBack: () => void;
}

export function WorkflowPage({ onBack }: Props) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [list, setList] = useState<Workflow[] | null>(null);
  const [templates, setTemplates] = useState<WorkflowTemplateRef[]>([]);
  const [agents, setAgents] = useState<AgentView[]>([]);
  const [wf, setWf] = useState<Workflow | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [ink, setInk] = useState(INK[0]);
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const [linking, setLinking] = useState<{ from: string; handle?: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');

  // 调试面板
  const [debugOpen, setDebugOpen] = useState(false);
  const [debugInputs, setDebugInputs] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [run, setRun] = useState<WorkflowRun | null>(null);
  const [liveStatus, setLiveStatus] = useState<Record<string, 'running' | 'ok' | 'error' | 'skipped'>>({});
  const [history, setHistory] = useState<WorkflowRun[]>([]);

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
      setWf((cur) => (cur && l.some((x) => x.id === cur.id) ? cur : (l[0] ?? null)));
    } catch (e) {
      message.error(errorText(e));
      setList([]);
    }
  }, [message]);

  useEffect(() => {
    void load();
    void api.call<WorkflowTemplateRef[]>('workflows.templates').then(setTemplates).catch(() => setTemplates([]));
    void api.call<AgentView[]>('agents.list').then(setAgents).catch(() => setAgents([]));
  }, [load]);

  const patchNode = (id: string, patch: Partial<WorkflowNode>) => {
    setWf((cur) => (cur ? { ...cur, nodes: cur.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) } : cur));
    setDirty(true);
  };

  const removeNode = (id: string) => {
    setWf((cur) => (cur ? { ...cur, nodes: cur.nodes.filter((n) => n.id !== id), edges: cur.edges.filter((e) => e.from !== id && e.to !== id) } : cur));
    setSelected(null);
    setDirty(true);
  };

  const addNodeAt = (kind: WorkflowNodeKind, x: number, y: number) => {
    if (!wf) return;
    const id = `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const node: WorkflowNode = {
      id,
      kind,
      x: Math.round(x),
      y: Math.round(y),
      title: kindLabel(kind),
      data: defaultData(kind),
    };
    setWf({ ...wf, nodes: [...wf.nodes, node] });
    setSelected(id);
    setDirty(true);
    setPaletteOpen(false);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLinking(null);
        setSearchOpen(false);
        setPaletteOpen(false);
      }
      const el = document.activeElement;
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
      if (!typing && (e.key === 'Delete' || e.key === 'Backspace') && selected) {
        e.preventDefault();
        setWf((cur) => (cur ? { ...cur, nodes: cur.nodes.filter((n) => n.id !== selected), edges: cur.edges.filter((x) => x.from !== selected && x.to !== selected) } : cur));
        setSelected(null);
        setDirty(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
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
        nodes: [{ id: 'start', kind: 'start', x: 120, y: 160, title: kindLabel('start'), data: defaultData('start') }],
        edges: [],
        strokes: [],
      });
      await load();
      setWf(w);
      setSelected(null);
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

  const save = async (): Promise<Workflow | null> => {
    if (!wf) return null;
    try {
      const w = await api.call<Workflow>('workflows.save', wf.id, {
        title: wf.title,
        description: wf.description ?? '',
        agentId: wf.agentId ?? '',
        nodes: wf.nodes,
        edges: wf.edges,
        strokes: wf.strokes,
      });
      setWf(w);
      setDirty(false);
      await load();
      return w;
    } catch (e) {
      message.error(errorText(e));
      return null;
    }
  };

  const saveManual = async () => {
    const w = await save();
    if (w) message.success(t('wf.saved'));
  };

  const del = async () => {
    if (!wf) return;
    try {
      const l = await api.call<Workflow[]>('workflows.delete', wf.id);
      setList(l);
      setWf(l[0] ?? null);
      setSelected(null);
      setRun(null);
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const openDebug = () => {
    if (!wf) return;
    setDebugOpen(true);
    setRun(null);
    setLiveStatus({});
    void api.call<WorkflowRun[]>('workflows.runs', wf.id, 20).then(setHistory).catch(() => setHistory([]));
  };

  const doRun = async () => {
    if (!wf) return;
    setRunning(true);
    setRun(null);
    setLiveStatus({});
    try {
      const saved = dirty ? await save() : wf;
      if (!saved) return;
      const inputs: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(debugInputs)) if (v !== '') inputs[k] = v;
      const r = await api.call<WorkflowRun>('workflows.run', saved.id, inputs);
      setRun(r);
      setHistory((h) => [r, ...h.filter((x) => x.id !== r.id)].slice(0, 20));
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setRunning(false);
    }
  };

  // 逐节点进度：后端运行时会推 workflow-run 事件
  useEffect(() => {
    if (!wfId) return;
    return api.onEvent((evt) => {
      if (evt.type !== 'workflow-run' || evt.workflowId !== wfId) return;
      if (evt.event === 'node-start' && evt.nodeId) {
        setLiveStatus((s) => ({ ...s, [evt.nodeId!]: 'running' }));
      } else if (evt.event === 'node-end' && evt.nodeId && evt.step) {
        setLiveStatus((s) => ({ ...s, [evt.nodeId!]: evt.step!.status }));
      } else if (evt.event === 'run-end' && evt.run) {
        setRun(evt.run);
      }
    });
  }, [wfId]);

  const connect = (from: string, to: string, handle?: string) => {
    if (!wf || from === to) return;
    if (wf.edges.some((e) => e.from === from && e.to === to && (e.sourceHandle ?? '') === (handle ?? ''))) return;
    const edge: WorkflowEdge = {
      id: `e-${from}-${to}-${handle ?? 'x'}-${Math.random().toString(36).slice(2, 4)}`,
      from,
      to,
      ...(handle ? { sourceHandle: handle } : {}),
    };
    setWf({ ...wf, edges: [...wf.edges, edge] });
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
        pos.set(id, { x: 80 + l * 300, y: 80 + i * 150 });
      });
    });
    setWf({ ...wf, nodes: wf.nodes.map((n) => ({ ...n, ...(pos.get(n.id) ?? {}) })) });
    setDirty(true);
    setTimeout(fitView, 60);
  };

  // ===== 画布交互 =====
  const onMouseDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('.wf-node') || (e.target as HTMLElement).closest('.wf-palette')) return;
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
    if (linking && linking.from !== n.id) {
      connect(linking.from, n.id, linking.handle);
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

  /** 当前节点能用到的上游变量 */
  const refsFor = useCallback(
    (nodeId: string | null): Array<{ ref: string; label: string }> => {
      if (!wf || !nodeId) return [];
      const byId = new Map(wf.nodes.map((n) => [n.id, n]));
      const seen = new Set<string>([nodeId]);
      const stack = wf.edges.filter((e) => e.to === nodeId).map((e) => e.from);
      const out: Array<{ ref: string; label: string }> = [];
      while (stack.length) {
        const id = stack.pop()!;
        if (seen.has(id)) continue;
        seen.add(id);
        const n = byId.get(id);
        if (!n) continue;
        for (const v of outputsOf(n)) out.push({ ref: `{{#${n.id}.${v}#}}`, label: `${n.title || n.id}.${v}` });
        for (const e of wf.edges.filter((x) => x.to === id)) stack.push(e.from);
      }
      return out;
    },
    [wf],
  );

  const searchHits = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return nodes.filter((n) => `${n.title ?? ''} ${JSON.stringify(n.data ?? {})}`.toLowerCase().includes(q)).slice(0, 12);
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
  const setData = (patch: Partial<WorkflowNodeData>) => {
    if (!current) return;
    patchNode(current.id, { data: { ...current.data, ...patch } });
  };
  const refs = refsFor(current?.id ?? null);

  // ===== 属性面板 =====
  const renderInspector = () => {
    if (!current) return <div className="wf-insp-empty">{t('wf.selectNode')}</div>;
    const d = current.data ?? {};
    const runnable = RUNNABLE.has(current.kind);

    return (
      <>
        <div className="wf-insp-head">
          <span>{kindLabel(current.kind)}</span>
          <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => removeNode(current.id)} />
        </div>
        <label className="field-label">{t('wf.nodeTitle')}</label>
        <Input value={current.title ?? ''} onChange={(e) => patchNode(current.id, { title: e.target.value })} />

        {current.kind === 'start' && (
          <VariablesEditor
            title={tr('输入变量', 'Input variables')}
            vars={d.inputs ?? []}
            onChange={(inputs) => setData({ inputs })}
            withDefault
          />
        )}

        {current.kind === 'llm' && (
          <>
            <label className="field-label" style={{ marginTop: 12 }}>{tr('系统提示词', 'System prompt')}</label>
            <TemplateField value={d.system ?? ''} onChange={(v) => setData({ system: v })} refs={refs} rows={3} />
            <label className="field-label" style={{ marginTop: 12 }}>{t('wf.prompt')}</label>
            <TemplateField value={d.prompt ?? ''} onChange={(v) => setData({ prompt: v })} refs={refs} rows={7} />
            <div className="wf-field-row">
              <div>
                <label className="field-label">{tr('模型', 'Model')}</label>
                <Input value={d.model ?? ''} placeholder={tr('默认模型', 'Default model')} onChange={(e) => setData({ model: e.target.value })} />
              </div>
              <div style={{ width: 110 }}>
                <label className="field-label">{tr('温度', 'Temperature')}</label>
                <InputNumber min={0} max={2} step={0.1} style={{ width: '100%' }} value={d.temperature} onChange={(v) => setData({ temperature: v ?? 0.7 })} />
              </div>
            </div>
          </>
        )}

        {current.kind === 'code' && (
          <>
            <VariablesEditor
              title={tr('输入（从上游取值）', 'Inputs (from upstream)')}
              vars={d.codeInputs ?? []}
              onChange={(codeInputs) => setData({ codeInputs })}
              refs={refs}
              sourceOnly
            />
            <label className="field-label" style={{ marginTop: 12 }}>{tr('代码（必须 return 一个对象）', 'Code (must return an object)')}</label>
            <Input.TextArea
              className="wf-code"
              value={d.code ?? ''}
              autoSize={{ minRows: 8, maxRows: 20 }}
              onChange={(e) => setData({ code: e.target.value })}
            />
            <p className="field-hint">
              {tr(
                '可用 inputs.xxx 取值；沙箱里拿不到 require / process / 网络，eval 与 Function 被禁，超时会强杀。',
                'Use inputs.xxx. No require / process / network; eval and Function are blocked; timeouts kill it.',
              )}
            </p>
            <VariablesEditor
              title={tr('输出变量', 'Output variables')}
              vars={d.codeOutputs ?? []}
              onChange={(codeOutputs) => setData({ codeOutputs })}
              nameOnly
            />
          </>
        )}

        {current.kind === 'if-else' && <BranchesEditor branches={d.branches ?? []} onChange={(branches) => setData({ branches })} refs={refs} />}

        {current.kind === 'template' && (
          <>
            <label className="field-label" style={{ marginTop: 12 }}>{tr('模板内容', 'Template')}</label>
            <TemplateField value={d.template ?? ''} onChange={(v) => setData({ template: v })} refs={refs} rows={8} />
          </>
        )}

        {current.kind === 'variable-aggregator' && (
          <>
            <label className="field-label" style={{ marginTop: 12 }}>{tr('要聚合的变量', 'Variables to aggregate')}</label>
            {(d.aggregate ?? []).map((v, i) => (
              <div key={i} className="wf-list-row">
                <Input value={v} placeholder="{{#节点.变量#}}" onChange={(e) => setData({ aggregate: (d.aggregate ?? []).map((x, idx) => (idx === i ? e.target.value : x)) })} />
                <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => setData({ aggregate: (d.aggregate ?? []).filter((_, idx) => idx !== i) })} />
              </div>
            ))}
            <div className="wf-list-row">
              <Button size="small" icon={<PlusOutlined />} onClick={() => setData({ aggregate: [...(d.aggregate ?? []), ''] })}>{tr('加一个', 'Add')}</Button>
              <Dropdown
                trigger={['click']}
                menu={{ items: refs.map((r) => ({ key: r.ref, label: r.label })), onClick: ({ key }) => setData({ aggregate: [...(d.aggregate ?? []), key] }) }}
              >
                <Button size="small">{tr('从上游选', 'Pick upstream')}</Button>
              </Dropdown>
            </div>
            <label className="field-label" style={{ marginTop: 12 }}>{tr('分隔符', 'Separator')}</label>
            <Input value={d.separator ?? ''} placeholder="\n\n" onChange={(e) => setData({ separator: e.target.value })} />
          </>
        )}

        {current.kind === 'human-input' && (
          <>
            <label className="field-label" style={{ marginTop: 12 }}>{tr('要问的话', 'Question')}</label>
            <TemplateField value={d.ask ?? ''} onChange={(v) => setData({ ask: v })} refs={refs} rows={4} />
            <label className="field-label" style={{ marginTop: 12 }}>{tr('形式', 'Form')}</label>
            <Select
              style={{ width: '100%' }}
              value={d.formType ?? 'text'}
              options={[
                { value: 'text', label: tr('自由回答', 'Free text') },
                { value: 'approve', label: tr('同意 / 拒绝', 'Approve / decline') },
              ]}
              onChange={(v) => setData({ formType: v as 'text' | 'approve' })}
            />
            <AgentPicker value={d.agentId ?? ''} agents={agents} onChange={(agentId) => setData({ agentId })} />
          </>
        )}

        {current.kind === 'knowledge-retrieval' && (
          <>
            <label className="field-label" style={{ marginTop: 12 }}>{tr('检索内容', 'Query')}</label>
            <TemplateField value={d.query ?? ''} onChange={(v) => setData({ query: v })} refs={refs} rows={4} />
            <AgentPicker value={d.agentId ?? ''} agents={agents} onChange={(agentId) => setData({ agentId })} />
            <div className="wf-field-row">
              <div>
                <label className="field-label">{tr('取前几条', 'Top K')}</label>
                <InputNumber min={1} max={20} style={{ width: '100%' }} value={d.topK ?? 5} onChange={(v) => setData({ topK: v ?? 5 })} />
              </div>
              <div>
                <label className="field-label">{tr('最低分', 'Min score')}</label>
                <InputNumber min={0} style={{ width: '100%' }} value={d.scoreThreshold ?? 0} onChange={(v) => setData({ scoreThreshold: v ?? 0 })} />
              </div>
            </div>
          </>
        )}

        {current.kind === 'end' && (
          <>
            <label className="field-label" style={{ marginTop: 12 }}>{tr('输出变量', 'Outputs')}</label>
            {(d.endOutputs ?? []).map((o, i) => (
              <div key={i} className="wf-list-row">
                <Input style={{ width: 110 }} value={o.name} placeholder="name" onChange={(e) => setData({ endOutputs: (d.endOutputs ?? []).map((x, idx) => (idx === i ? { ...x, name: e.target.value } : x)) })} />
                <Input value={o.value} placeholder="{{#节点.变量#}}" onChange={(e) => setData({ endOutputs: (d.endOutputs ?? []).map((x, idx) => (idx === i ? { ...x, value: e.target.value } : x)) })} />
                <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => setData({ endOutputs: (d.endOutputs ?? []).filter((_, idx) => idx !== i) })} />
              </div>
            ))}
            <div className="wf-list-row">
              <Button size="small" icon={<PlusOutlined />} onClick={() => setData({ endOutputs: [...(d.endOutputs ?? []), { name: `out${(d.endOutputs ?? []).length + 1}`, value: '' }] })}>{tr('加一个', 'Add')}</Button>
            </div>
            <label className="field-label" style={{ marginTop: 12 }}>{t('wf.outputPath')}</label>
            <Input value={d.path ?? ''} placeholder="result.md" onChange={(e) => setData({ path: e.target.value })} />
            <p className="field-hint">{t('wf.outputHint')}</p>
          </>
        )}

        {current.kind === 'shape' && (
          <>
            <label className="field-label" style={{ marginTop: 12 }}>{t('wf.shapeKind')}</label>
            <Button size="small" onClick={() => setData({ shape: d.shape === 'ellipse' ? 'rect' : 'ellipse' })}>
              {d.shape === 'ellipse' ? t('wf.ellipse') : t('wf.rect')}
            </Button>
            <ColorRow value={d.color} onChange={(color) => setData({ color })} />
          </>
        )}

        {(current.kind === 'note' || current.kind === 'text') && (
          <>
            <label className="field-label" style={{ marginTop: 12 }}>{current.kind === 'note' ? t('wf.note') : t('wf.text')}</label>
            <Input.TextArea value={d.text ?? ''} autoSize={{ minRows: 6, maxRows: 14 }} onChange={(e) => setData({ text: e.target.value })} />
            {current.kind === 'note' && (
              <ColorRow value={d.color} onChange={(color) => setData({ color })} colors={['#f0c14b', '#4ade80', '#c9b8ff', '#ff9b9b']} />
            )}
          </>
        )}

        {runnable && current.kind !== 'start' && (
          <>
            <label className="field-label" style={{ marginTop: 14 }}>{tr('高级', 'Advanced')}</label>
            <div className="wf-field-row">
              <div>
                <label className="field-label">{tr('出错时', 'On error')}</label>
                <Select
                  style={{ width: '100%' }}
                  value={d.errorStrategy ?? 'terminate'}
                  options={[
                    { value: 'terminate', label: tr('停下', 'Stop') },
                    { value: 'continue', label: tr('继续跑别的分支', 'Continue') },
                  ]}
                  onChange={(v) => setData({ errorStrategy: v as 'terminate' | 'continue' })}
                />
              </div>
              <div style={{ width: 100 }}>
                <label className="field-label">{tr('超时（秒）', 'Timeout (s)')}</label>
                <InputNumber min={1} max={3600} style={{ width: '100%' }} value={d.timeoutSec} onChange={(v) => setData({ timeoutSec: v ?? undefined })} />
              </div>
              <div style={{ width: 90 }}>
                <label className="field-label">{tr('重试', 'Retry')}</label>
                <InputNumber min={0} max={3} style={{ width: '100%' }} value={d.retry ?? 0} onChange={(v) => setData({ retry: v ?? 0 })} />
              </div>
            </div>
          </>
        )}

        <div className="wf-insp-foot">
          <Button size="small" icon={<NodeIndexOutlined />} onClick={() => setLinking({ from: current.id })}>{t('wf.linkFrom')}</Button>
        </div>
      </>
    );
  };

  const startNode = nodes.find((n) => n.kind === 'start');
  const startVars = startNode?.data.inputs ?? [];

  return (
    <section className="main wf-page">
      <div className="chat-head">
        <button className="crumb-back" onClick={onBack}><ArrowLeftOutlined /> {t('wf.back')}</button>
        <Dropdown
          trigger={['click']}
          menu={{
            items: (list ?? []).map((w) => ({ key: w.id, label: w.title })),
            onClick: ({ key }) => {
              const w = list?.find((x) => x.id === key) ?? null;
              setWf(w);
              setSelected(null);
              setDirty(false);
            },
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
                items: templates.map((tpl) => ({ key: `${tpl.pluginId}:${tpl.index}`, label: `${tpl.title}（${tpl.pluginName} · ${tpl.nodeCount} ${tr('个节点', 'nodes')}）` })),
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
          <Button size="small" icon={<SaveOutlined />} disabled={!wf || !dirty} onClick={() => void saveManual()}>{t('wf.save')}</Button>
          <Button size="small" icon={<DeleteOutlined />} danger disabled={!wf} onClick={() => void del()}>{t('wf.delete')}</Button>
          <Button size="small" type="primary" icon={<PlayCircleOutlined />} loading={running} disabled={!wf} onClick={openDebug}>{tr('调试运行', 'Debug & run')}</Button>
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
                const hs = handlesOf(a);
                const idx = Math.max(0, hs.findIndex((h) => (h.id ?? '') === (e.sourceHandle ?? '')));
                const y1 = branchPortY(a, idx, hs.length);
                const x1 = a.x + NODE_W;
                const x2 = b.x;
                const y2 = b.y + NODE_H / 2;
                const mid = Math.max(40, Math.abs(x2 - x1) / 2);
                const active = liveStatus[e.from] === 'ok' || liveStatus[e.to] === 'running';
                return <path key={e.id} d={`M ${x1} ${y1} C ${x1 + mid} ${y1}, ${x2 - mid} ${y2}, ${x2} ${y2}`} className={`wf-edge ${active ? 'active' : ''}`} />;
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

            {nodes.map((n) => {
              const hs = handlesOf(n);
              const ls = liveStatus[n.id];
              return (
                <div
                  key={n.id}
                  className={`wf-node kind-${n.kind} ${selected === n.id ? 'on' : ''} ${ls ? `run-${ls}` : ''}`}
                  style={{
                    left: n.x,
                    top: n.y,
                    width: NODE_W,
                    minHeight: NODE_H,
                    ...(n.kind === 'shape'
                      ? { background: 'transparent', border: 0, boxShadow: 'none', borderRadius: n.data.shape === 'ellipse' ? '50%' : 12, outline: `3px solid ${n.data.color || '#8b6cf6'}`, outlineOffset: -3 }
                      : {}),
                    ...(n.kind === 'note' ? { background: n.data.color || '#f0c14b', color: '#2b2b33', borderColor: 'transparent' } : {}),
                  }}
                  onMouseDown={(e) => onNodeDown(e, n)}
                >
                  {n.kind === 'shape' ? (
                    <div className="wf-shape-label" style={{ color: n.data.color || '#8b6cf6' }}>{n.title}</div>
                  ) : (
                    <>
                      <div className="wf-node-head">
                        <span className={`wf-kind k-${n.kind}`}>{KIND_META[n.kind].icon}{kindLabel(n.kind)}</span>
                        <span className="wf-node-title">{n.title || ''}</span>
                      </div>
                      <div className="wf-node-body">{preview(n)}</div>
                    </>
                  )}
                  <span className="wf-port in" />
                  {hs.map((h, i) => (
                    <span
                      key={h.id ?? 'out'}
                      className={`wf-port out ${h.id ? 'branch' : ''}`}
                      style={{ top: branchPortY(n, i, hs.length) - n.y }}
                      title={h.label || t('wf.link')}
                      onMouseDown={(ev) => { ev.stopPropagation(); setLinking({ from: n.id, handle: h.id }); }}
                    />
                  ))}
                  {hs.length > 1 && hs.map((h, i) => (
                    <span key={`tag-${h.id}`} className="wf-port-tag" style={{ top: branchPortY(n, i, hs.length) - n.y }}>{h.label}</span>
                  ))}
                </div>
              );
            })}
          </div>

          {paletteOpen && (
            <div className="wf-palette" onMouseDown={(e) => e.stopPropagation()}>
              <div className="wf-palette-head">
                <span>{tr('节点库', 'Node library')}</span>
                <Button size="small" type="text" icon={<CloseOutlined />} onClick={() => setPaletteOpen(false)} />
              </div>
              <div className="wf-palette-body">
                {PALETTE.map((g) => (
                  <div key={g.zh} className="wf-palette-group">
                    <div className="wf-palette-title">{tr(g.zh, g.en)}</div>
                    {g.kinds.map((k) => (
                      <button
                        key={k}
                        className="wf-palette-item"
                        onClick={() => {
                          const el = canvasRef.current;
                          const cx = el ? (el.clientWidth / 2 - view.x) / view.scale : 240;
                          const cy = el ? (el.clientHeight / 2 - view.y) / view.scale : 200;
                          addNodeAt(k, cx + Math.random() * 40, cy + Math.random() * 40);
                        }}
                      >
                        <span className={`wf-kind k-${k}`}>{KIND_META[k].icon}</span>
                        <span>{kindLabel(k)}</span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}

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
                      <span className={`wf-kind k-${n.kind}`}>{kindLabel(n.kind)}</span>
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

        <aside className="wf-inspector">{renderInspector()}</aside>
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
          <Tooltip title={t('wf.toolNote')}><Button size="small" type={tool === 'note' ? 'primary' : 'text'} icon={<EditOutlined />} onClick={() => setTool('note')} /></Tooltip>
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
          <Button size="small" icon={<PlusOutlined />} disabled={!wf} onClick={() => setPaletteOpen((v) => !v)}>{t('wf.addNode')}</Button>
          <span className="muted">{t('wf.nodes', { n: nodes.length })} · {t('wf.edges', { n: edges.length })}</span>
          <span className="muted">{dirty ? t('wf.unsaved') : t('wf.savedState')}</span>
        </div>
      </div>

      <Modal
        open={debugOpen}
        onCancel={() => setDebugOpen(false)}
        footer={null}
        width={940}
        destroyOnHidden
        title={`${tr('调试运行', 'Debug & run')} · ${wf?.title ?? ''}`}
      >
        <div className="wf-debug">
          <div className="wf-debug-side">
            <div className="wf-debug-title">{tr('输入', 'Inputs')}</div>
            {startVars.length === 0 && <p className="field-hint">{tr('这个工作流没有开始节点变量，直接运行即可。', 'No start-node variables; just run it.')}</p>}
            {startVars.map((v) => (
              <div key={v.name} style={{ marginBottom: 10 }}>
                <label className="field-label">
                  {v.label || v.name}{v.required ? ' *' : ''} <span className="muted">{v.type ?? 'string'}</span>
                </label>
                {v.type === 'object' || v.type === 'array' ? (
                  <Input.TextArea
                    rows={3}
                    placeholder={v.default || (v.type === 'array' ? '["a","b"]' : '{"k":"v"}')}
                    value={debugInputs[v.name] ?? ''}
                    onChange={(e) => setDebugInputs((s) => ({ ...s, [v.name]: e.target.value }))}
                  />
                ) : (
                  <Input
                    placeholder={v.default || v.name}
                    value={debugInputs[v.name] ?? ''}
                    onChange={(e) => setDebugInputs((s) => ({ ...s, [v.name]: e.target.value }))}
                  />
                )}
                {v.description && <p className="field-hint">{v.description}</p>}
              </div>
            ))}
            <Button type="primary" block icon={<PlayCircleOutlined />} loading={running} onClick={() => void doRun()}>
              {running ? tr('运行中…', 'Running…') : tr('开始运行', 'Run')}
            </Button>
            {history.length > 0 && (
              <>
                <div className="wf-debug-title" style={{ marginTop: 18 }}>{tr('历史运行', 'History')}</div>
                <div className="wf-history">
                  {history.slice(0, 8).map((h) => (
                    <button key={h.id} className={run?.id === h.id ? 'on' : ''} onClick={() => setRun(h)}>
                      <span className={`wf-dot ${h.status}`} />
                      <span>{new Date(h.startedAt).toLocaleString()}</span>
                      <span className="muted">{h.status === 'completed' ? tr('完成', 'done') : tr('失败', 'failed')}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="wf-debug-main">
            {running && (
              <div className="wf-debug-live">
                <Spin size="small" />
                <span>{tr('正在执行…', 'Running…')}</span>
                <div className="wf-live-list">
                  {nodes.filter((n) => RUNNABLE.has(n.kind)).map((n) => (
                    <span key={n.id} className={`wf-live-chip ${liveStatus[n.id] ?? ''}`}>
                      {liveStatus[n.id] === 'running' ? '⏳' : liveStatus[n.id] === 'ok' ? '✓' : liveStatus[n.id] === 'error' ? '✗' : liveStatus[n.id] === 'skipped' ? '–' : '·'} {n.title || n.id}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {!running && !run && <div className="wf-insp-empty">{tr('填好输入后点「开始运行」，这里会逐个节点显示结果。', 'Fill inputs and hit Run; per-node results show here.')}</div>}
            {run && (
              <>
                <div className={`wf-run-summary ${run.status}`}>
                  <b>{run.status === 'completed' ? tr('运行完成', 'Completed') : tr('运行失败', 'Failed')}</b>
                  {typeof run.ms === 'number' && <span className="muted">{run.ms}ms</span>}
                  {run.error && <span className="wf-run-err">{run.error}</span>}
                </div>
                <div className="wf-run">
                  {run.steps.map((s, i) => (
                    <div key={`${s.nodeId}-${i}`} className={`wf-run-step ${s.status}`}>
                      <div className="wf-run-head">
                        <span className={`wf-dot ${s.status}`} />
                        <span className="wf-kind">{s.kind}</span>
                        <span className="wf-run-title">{s.title || s.nodeId}</span>
                        {s.branch && <span className="wf-branch-tag">→ {s.branch}</span>}
                        <span className="muted">{s.ms}ms</span>
                      </div>
                      {s.error && <div className="wf-run-err">{s.error}</div>}
                      {s.input && (
                        <details className="wf-io">
                          <summary>{tr('输入', 'Input')}</summary>
                          <pre className="wf-run-out">{s.input}</pre>
                        </details>
                      )}
                      {s.output && (
                        <details className="wf-io" open={s.status !== 'skipped'}>
                          <summary>{tr('输出', 'Output')}</summary>
                          <pre className="wf-run-out">{s.output}</pre>
                        </details>
                      )}
                    </div>
                  ))}
                  {run.outputs && Object.keys(run.outputs).length > 0 && (
                    <div className="wf-run-step ok">
                      <div className="wf-run-head"><span className="wf-dot ok" /><span className="wf-run-title">{tr('最终输出', 'Final outputs')}</span></div>
                      <pre className="wf-run-out">{JSON.stringify(run.outputs, null, 2)}</pre>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </Modal>
    </section>
  );
}

// ===== 小的表单部件 =====

function ColorRow({ value, onChange, colors = INK }: { value?: string; onChange: (c: string) => void; colors?: string[] }) {
  return (
    <div className="wf-ink-row">
      {colors.map((c) => (
        <button key={c} className={`wf-ink ${value === c ? 'on' : ''}`} style={{ background: c }} onClick={() => onChange(c)} />
      ))}
    </div>
  );
}

/** 带「插入变量」下拉的文本域：插入到光标位置 */
function TemplateField({
  value,
  onChange,
  refs,
  rows = 5,
  hint,
}: {
  value: string;
  onChange: (v: string) => void;
  refs: Array<{ ref: string; label: string }>;
  rows?: number;
  hint?: string;
}) {
  const ta = useRef<{ resizableTextArea?: { textArea: HTMLTextAreaElement } } | null>(null);
  const insert = (ref: string) => {
    const el = ta.current?.resizableTextArea?.textArea;
    if (!el) {
      onChange(`${value}${ref}`);
      return;
    }
    const s = el.selectionStart ?? value.length;
    const e2 = el.selectionEnd ?? s;
    onChange(`${value.slice(0, s)}${ref}${value.slice(e2)}`);
    requestAnimationFrame(() => {
      el.focus();
      const p = s + ref.length;
      el.setSelectionRange(p, p);
    });
  };
  return (
    <>
      <div className="wf-var-bar">
        <Dropdown
          trigger={['click']}
          menu={{
            items: refs.length
              ? refs.map((r) => ({ key: r.ref, label: `${r.label}  ${r.ref}` }))
              : [{ key: '__none', label: tr('上游还没有可用的变量', 'No upstream variables yet'), disabled: true }],
            onClick: ({ key }) => { if (key !== '__none') insert(key); },
          }}
        >
          <Button size="small" icon={<PlusOutlined />}>{tr('插入变量', 'Insert variable')}</Button>
        </Dropdown>
        <span className="field-hint">{hint ?? tr('用 {{#节点id.变量#}} 取上游输出', 'Reference upstream output as {{#nodeId.var#}}')}</span>
      </div>
      <Input.TextArea
        ref={ta as never}
        value={value}
        autoSize={{ minRows: rows, maxRows: rows + 8 }}
        onChange={(e) => onChange(e.target.value)}
      />
    </>
  );
}

/** 变量声明编辑：起点输入 / 代码输入输出 */
function VariablesEditor({
  title,
  vars,
  onChange,
  refs,
  withDefault,
  sourceOnly,
  nameOnly,
}: {
  title: string;
  vars: WorkflowVariable[];
  onChange: (v: WorkflowVariable[]) => void;
  refs?: Array<{ ref: string; label: string }>;
  withDefault?: boolean;
  sourceOnly?: boolean;
  nameOnly?: boolean;
}) {
  const patch = (i: number, p: Partial<WorkflowVariable>) => onChange(vars.map((v, idx) => (idx === i ? { ...v, ...p } : v)));
  return (
    <>
      <label className="field-label" style={{ marginTop: 12 }}>{title}</label>
      {vars.map((v, i) => (
        <div key={i} className="wf-var-card">
          <div className="wf-list-row">
            <Input style={{ width: 120 }} value={v.name} placeholder="name" onChange={(e) => patch(i, { name: e.target.value })} />
            <Input style={{ flex: 1 }} value={v.label ?? ''} placeholder={tr('显示名', 'Label')} onChange={(e) => patch(i, { label: e.target.value })} />
            <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => onChange(vars.filter((_, idx) => idx !== i))} />
          </div>
          {!nameOnly && (
            <div className="wf-list-row" style={{ marginTop: 6 }}>
              {!sourceOnly && (
                <Select
                  style={{ width: 110 }}
                  value={v.type ?? 'string'}
                  options={VALUE_TYPES}
                  onChange={(type) => patch(i, { type })}
                />
              )}
              {sourceOnly ? (
                <Select
                  style={{ flex: 1 }}
                  allowClear
                  showSearch
                  placeholder="{{#节点.变量#}}"
                  value={v.source || undefined}
                  options={(refs ?? []).map((r) => ({ value: r.ref, label: `${r.label}  ${r.ref}` }))}
                  onChange={(source) => patch(i, { source: source ?? '' })}
                />
              ) : (
                withDefault && (
                  <Input
                    style={{ flex: 1 }}
                    value={v.default ?? ''}
                    placeholder={tr('默认值（可不填）', 'Default (optional)')}
                    onChange={(e) => patch(i, { default: e.target.value })}
                  />
                )
              )}
              {!sourceOnly && (
                <Select
                  style={{ width: 92 }}
                  value={v.required ? 'yes' : 'no'}
                  options={[
                    { value: 'yes', label: tr('必填', 'Required') },
                    { value: 'no', label: tr('可选', 'Optional') },
                  ]}
                  onChange={(x) => patch(i, { required: x === 'yes' })}
                />
              )}
            </div>
          )}
        </div>
      ))}
      <Button size="small" icon={<PlusOutlined />} onClick={() => onChange([...vars, { name: `v${vars.length + 1}`, type: 'string' }])}>
        {tr('加一个变量', 'Add variable')}
      </Button>
    </>
  );
}

function AgentPicker({
  value,
  agents,
  onChange,
}: {
  value: string;
  agents: AgentView[];
  onChange: (id: string) => void;
}) {
  return (
    <>
      <label className="field-label" style={{ marginTop: 12 }}>{tr('用哪位助手的知识库 / 待办', "Which agent's knowledge / inbox")}</label>
      <Select
        style={{ width: '100%' }}
        allowClear
        placeholder={tr('默认用第一个助手', 'First agent by default')}
        value={value || undefined}
        options={agents.map((a) => ({ value: a.id, label: a.name }))}
        onChange={(v) => onChange(v ?? '')}
      />
    </>
  );
}

function BranchesEditor({
  branches,
  onChange,
  refs,
}: {
  branches: WorkflowBranch[];
  onChange: (b: WorkflowBranch[]) => void;
  refs: Array<{ ref: string; label: string }>;
}) {
  const patch = (i: number, p: Partial<WorkflowBranch>) => onChange(branches.map((b, idx) => (idx === i ? { ...b, ...p } : b)));
  const patchCond = (i: number, ci: number, p: Partial<WorkflowCondition>) =>
    patch(i, { conditions: (branches[i].conditions ?? []).map((c, idx) => (idx === ci ? { ...c, ...p } : c)) });
  return (
    <>
      <label className="field-label" style={{ marginTop: 12 }}>{tr('条件分支', 'Branches')}</label>
      {branches.map((b, i) => (
        <div key={b.id} className="wf-var-card">
          <div className="wf-list-row">
            <Input style={{ width: 110 }} value={b.id} placeholder="id" onChange={(e) => patch(i, { id: e.target.value })} />
            <Input style={{ flex: 1 }} value={b.label ?? ''} placeholder={tr('分支名', 'Label')} onChange={(e) => patch(i, { label: e.target.value })} />
            <Select
              style={{ width: 90 }}
              value={b.logic ?? 'and'}
              options={[{ value: 'and', label: tr('全部满足', 'AND') }, { value: 'or', label: tr('任一满足', 'OR') }]}
              onChange={(logic) => patch(i, { logic: logic as 'and' | 'or' })}
            />
            <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => onChange(branches.filter((_, idx) => idx !== i))} />
          </div>
          {(b.conditions ?? []).map((c, ci) => (
            <div key={ci} className="wf-list-row" style={{ marginTop: 6 }}>
              <Dropdown
                trigger={['click']}
                menu={{ items: refs.map((r) => ({ key: r.ref, label: r.label })), onClick: ({ key }) => patchCond(i, ci, { left: key }) }}
              >
                <Button size="small">@</Button>
              </Dropdown>
              <Input style={{ flex: 1 }} value={c.left} placeholder="{{#节点.变量#}}" onChange={(e) => patchCond(i, ci, { left: e.target.value })} />
              <Select
                style={{ width: 110 }}
                value={c.op}
                options={OPS.map((o) => ({ value: o.value, label: tr(o.zh, o.en) }))}
                onChange={(op) => patchCond(i, ci, { op: op as WorkflowConditionOp })}
              />
              {c.op !== 'empty' && c.op !== 'not-empty' && (
                <Input style={{ width: 110 }} value={c.right ?? ''} placeholder={tr('比较值', 'Value')} onChange={(e) => patchCond(i, ci, { right: e.target.value })} />
              )}
              <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => patch(i, { conditions: (b.conditions ?? []).filter((_, idx) => idx !== ci) })} />
            </div>
          ))}
          <Button size="small" icon={<PlusOutlined />} onClick={() => patch(i, { conditions: [...(b.conditions ?? []), { left: '', op: 'contains', right: '' }] })}>
            {tr('加条件', 'Add condition')}
          </Button>
        </div>
      ))}
      <Button size="small" icon={<PlusOutlined />} onClick={() => onChange([...branches, { id: `b${branches.length + 1}`, label: tr(`条件 ${branches.length + 1}`, `Case ${branches.length + 1}`), logic: 'and', conditions: [{ left: '', op: 'contains', right: '' }] }])}>
        {tr('加分支', 'Add branch')}
      </Button>
      <p className="field-hint">{tr('都不满足时走「否则」端口。', 'Otherwise the Else port is used.')}</p>
    </>
  );
}
