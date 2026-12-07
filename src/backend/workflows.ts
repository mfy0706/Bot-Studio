// 工作流：一张画布图（节点 + 连线），变量池驱动执行（见 workflow/engine.ts）。
// 节点类型对齐 Dify 的常见集合：开始/LLM/代码/条件分支/模板/变量聚合/人工确认/知识库检索/结束。
// 运行结果逐步落库（每步的输入快照、输出、耗时、失败原因），不假装成功。
import type {
  Workflow,
  WorkflowBranch,
  WorkflowCondition,
  WorkflowEdge,
  WorkflowNode,
  WorkflowNodeData,
  WorkflowNodeKind,
  WorkflowRun,
  WorkflowRunStep,
  WorkflowStroke,
  WorkflowValueType,
  WorkflowVariable,
} from '../shared/types.js';
import { asOptionalString, asString } from '../shared/utils.js';
import type { Db } from './db.js';
import { executeWorkflow, type WorkflowEngineDeps, type WorkflowRunEvent } from './workflow/engine.js';

interface WorkflowRow {
  id: string;
  title: string;
  description: string | null;
  agent_id: string | null;
  nodes: string;
  edges: string;
  strokes: string;
  created_at: string;
  updated_at: string;
}

interface RunRow {
  id: string;
  workflow_id: string;
  status: string;
  steps: string;
  inputs: string | null;
  outputs: string | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
  ms: number | null;
}

const KINDS = new Set<string>([
  'start',
  'llm',
  'code',
  'if-else',
  'template',
  'variable-aggregator',
  'human-input',
  'knowledge-retrieval',
  'end',
  'note',
  'text',
  'shape',
]);
const VALUE_TYPES = new Set<string>(['string', 'number', 'boolean', 'object', 'array']);
const CONDITION_OPS = new Set<string>([
  'eq',
  'neq',
  'contains',
  'not-contains',
  'starts-with',
  'ends-with',
  'empty',
  'not-empty',
  'gt',
  'gte',
  'lt',
  'lte',
  'is',
  'is-not',
]);
const MAX_NODES = 200;

export interface WorkflowDeps extends WorkflowEngineDeps {
  db: Db;
}

/** 助手建工作流时给的「人话规格」：目标 + 若干步骤 + 输出文件 */
export interface PipelineSpec {
  name: string;
  goal?: string;
  steps: Array<{ title?: string; prompt: string }>;
  output?: string;
}

/**
 * 把「目标 + 步骤」摊成一张可运行的画布：
 *   开始 → 第1步(llm) → 第2步(llm) → … → 结束(写文件)
 * 每一步都能用 {{#上一步.text#}} 拿到上一步结果，助手改起来也直观。
 */
export function pipelineGraph(spec: PipelineSpec): { nodes: WorkflowNode[]; edges: WorkflowEdge[] } {
  const steps = (spec.steps ?? [])
    .filter((s) => s && typeof s.prompt === 'string' && s.prompt.trim())
    .slice(0, 12);
  if (!steps.length) throw new Error('工作流至少要有一个有内容的步骤');
  const goal = (spec.goal ?? '').trim();
  const nodes: WorkflowNode[] = [];
  const edges: WorkflowEdge[] = [];

  nodes.push({
    id: 'start',
    kind: 'start',
    x: 40,
    y: 40,
    title: '开始',
    data: {
      inputs: goal ? [{ name: 'goal', type: 'string', label: '目标', default: goal }] : [],
    },
  });

  let prev = 'start';
  const stepIds: string[] = [];
  steps.forEach((s, idx) => {
    const id = `s${idx + 1}`;
    const parts = [s.prompt.trim()];
    if (goal) parts.push(`目标：{{#start.goal#}}`);
    if (prev !== 'start') parts.push(`上一步结果：\n{{#${prev}.text#}}`);
    nodes.push({
      id,
      kind: 'llm',
      x: 40 + (idx + 1) * 240,
      y: 40,
      title: (s.title ?? '').slice(0, 60) || `第 ${idx + 1} 步`,
      data: { prompt: parts.join('\n\n') },
    });
    edges.push({ id: `e-${prev}-${id}`, from: prev, to: id });
    prev = id;
    stepIds.push(id);
  });

  nodes.push({
    id: 'end',
    kind: 'end',
    x: 40 + (steps.length + 1) * 240,
    y: 40,
    title: '输出',
    data: {
      endOutputs: stepIds.map((sid, i) => ({ name: `step${i + 1}`, value: `{{#${sid}.text#}}` })),
      path: (spec.output ?? '').trim() || `${(spec.name || '工作流').replace(/[\\/:*?"<>|]/g, '-')}.md`,
    },
  });
  edges.push({ id: `e-${prev}-end`, from: prev, to: 'end' });
  return { nodes, edges };
}

/**
 * 反过来：如果这张画布是 pipelineGraph 摊出来的（开始 → s1..sN → 结束），把它还原成规格，
 * 助手才能「看一下现状再改」。界面上手工画的复杂画布会返回 null，不硬改别人的图。
 */
export function pipelineSpecOf(wf: Workflow): PipelineSpec | null {
  const nodes = wf.nodes;
  if (!nodes.length) return null;
  if (!nodes.every((n) => n.kind === 'start' || n.kind === 'llm' || n.kind === 'end')) return null;
  const start = nodes.find((n) => n.kind === 'start');
  const end = nodes.find((n) => n.kind === 'end');
  const llms = nodes.filter((n) => n.kind === 'llm').sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
  if (!end || !llms.length) return null;
  if (!llms.every((n, i) => n.id === `s${i + 1}`)) return null;
  return {
    name: wf.title,
    goal: (start?.data.inputs ?? []).find((v) => v.name === 'goal')?.default,
    steps: llms.map((n) => ({ title: n.title, prompt: stripInjected(n.data.prompt ?? '') })),
    output: end.data.path,
  };
}

/** 去掉 pipelineGraph 自动拼进去的上下文段落，还原成助手看到的步骤文案 */
function stripInjected(prompt: string): string {
  return prompt
    .replace(/\s*目标：\{\{#start\.goal#\}\}/g, '')
    .replace(/\s*上一步结果：\s*\{\{#s\d+\.text#\}\}/g, '')
    .trim();
}

export class Workflows {
  constructor(private readonly deps: WorkflowDeps) {}

  list(): Workflow[] {
    return this.deps.db.all<WorkflowRow>('SELECT * FROM workflows ORDER BY updated_at DESC').map(toWorkflow);
  }

  get(id: string): Workflow {
    const r = this.deps.db.get<WorkflowRow>('SELECT * FROM workflows WHERE id = ?', id);
    if (!r) throw new Error(`没有这个工作流：${id}`);
    return toWorkflow(r);
  }

  create(input: Record<string, unknown>): Workflow {
    const title = asString(input.title ?? '', 160).trim() || '未命名工作流';
    const id = `wf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const at = new Date().toISOString();
    const nodes = parseNodes(input.nodes);
    const edges = parseEdges(input.edges, nodes);
    const strokes = safeStrokes(JSON.stringify(input.strokes ?? []));
    const description = asOptionalString(input.description, 500) ?? null;
    const agentId = asOptionalString(input.agentId, 80) ?? null;
    this.deps.db.run(
      'INSERT INTO workflows (id, title, description, agent_id, nodes, edges, strokes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, title, description, agentId, JSON.stringify(nodes), JSON.stringify(edges), JSON.stringify(strokes), at, at,
    );
    return this.get(id);
  }

  save(id: string, patch: Record<string, unknown>): Workflow {
    const cur = this.get(id);
    const title = patch.title !== undefined ? asString(patch.title, 160).trim() || cur.title : cur.title;
    const description = patch.description !== undefined ? (asOptionalString(patch.description, 500) ?? null) : (cur.description ?? null);
    const agentId = patch.agentId !== undefined ? (asOptionalString(patch.agentId, 80) ?? null) : (cur.agentId ?? null);
    const nodes = patch.nodes !== undefined ? parseNodes(patch.nodes) : cur.nodes;
    const edges = patch.edges !== undefined ? parseEdges(patch.edges, nodes) : cur.edges;
    const strokes = patch.strokes !== undefined ? safeStrokes(JSON.stringify(patch.strokes)) : cur.strokes;
    this.deps.db.run(
      'UPDATE workflows SET title = ?, description = ?, agent_id = ?, nodes = ?, edges = ?, strokes = ?, updated_at = ? WHERE id = ?',
      title, description, agentId, JSON.stringify(nodes), JSON.stringify(edges), JSON.stringify(strokes), new Date().toISOString(), id,
    );
    return this.get(id);
  }

  remove(id: string): void {
    this.get(id);
    this.deps.db.transact(() => {
      this.deps.db.run('DELETE FROM workflow_runs WHERE workflow_id = ?', id);
      this.deps.db.run('DELETE FROM workflows WHERE id = ?', id);
    });
  }

  runs(id: string, limit = 20): WorkflowRun[] {
    this.get(id);
    return this.deps.db
      .all<RunRow>('SELECT * FROM workflow_runs WHERE workflow_id = ? ORDER BY started_at DESC LIMIT ?', id, Math.min(100, Math.max(1, limit)))
      .map(toRun);
  }

  /** 运行：按变量池推进；inputs 是起点变量的值（没给就用 start 节点上的默认值） */
  async run(
    id: string,
    inputs?: Record<string, unknown>,
    onEvent?: (e: WorkflowRunEvent) => void,
  ): Promise<WorkflowRun> {
    const wf = this.get(id);
    if (!wf.nodes.length) throw new Error('工作流是空的');
    const run = await executeWorkflow(wf, this.deps, { inputs, onEvent });
    this.deps.db.run(
      'INSERT INTO workflow_runs (id, workflow_id, status, steps, inputs, outputs, error, started_at, finished_at, ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      run.id,
      id,
      run.status,
      JSON.stringify(run.steps),
      JSON.stringify(run.inputs ?? {}),
      JSON.stringify(run.outputs ?? {}),
      run.error ?? null,
      run.startedAt,
      run.finishedAt ?? null,
      run.ms ?? null,
    );
    return run;
  }
}

function safeStrokes(raw: string | null): WorkflowStroke[] {
  try {
    const v = JSON.parse(raw ?? '[]') as unknown;
    if (!Array.isArray(v)) return [];
    return v.slice(0, 500).map((s) => {
      const o = s as { color?: unknown; width?: unknown; points?: unknown };
      const pts = Array.isArray(o.points) ? o.points.slice(0, 2000).map((p) => [Number((p as number[])[0]) || 0, Number((p as number[])[1]) || 0]) : [];
      return { color: String(o.color ?? '#ffffff').slice(0, 20), width: Math.min(40, Math.max(1, Number(o.width) || 3)), points: pts };
    });
  } catch {
    return [];
  }
}

function toWorkflow(r: WorkflowRow): Workflow {
  // 老库里的节点类型（trigger/prompt/output…）不在新模型里：读出时直接丢掉，
  // 免得界面拿到不认识的 kind 崩掉；线也一起过滤掉悬空引用。
  let nodes: WorkflowNode[] = [];
  try {
    const raw = JSON.parse(r.nodes) as unknown;
    if (Array.isArray(raw)) {
      nodes = raw
        .filter((n): n is Record<string, unknown> => Boolean(n) && typeof n === 'object' && KINDS.has(String((n as Record<string, unknown>).kind)))
        .slice(0, MAX_NODES)
        .map((n) => ({
          id: String(n.id ?? ''),
          kind: String(n.kind) as WorkflowNodeKind,
          x: Number(n.x) || 0,
          y: Number(n.y) || 0,
          title: typeof n.title === 'string' ? n.title : undefined,
          desc: typeof n.desc === 'string' ? n.desc : undefined,
          data: (n.data && typeof n.data === 'object' ? n.data : {}) as WorkflowNodeData,
        }))
        .filter((n) => n.id);
    }
  } catch {
    nodes = [];
  }
  const ids = new Set(nodes.map((n) => n.id));
  let edges: WorkflowEdge[] = [];
  try {
    const raw = JSON.parse(r.edges) as unknown;
    if (Array.isArray(raw)) {
      edges = raw
        .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object' && ids.has(String((e as Record<string, unknown>).from)) && ids.has(String((e as Record<string, unknown>).to)))
        .map((e) => ({
          id: String(e.id ?? `e-${String(e.from)}-${String(e.to)}`),
          from: String(e.from),
          to: String(e.to),
          ...(typeof e.sourceHandle === 'string' && e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
        }));
    }
  } catch {
    edges = [];
  }
  return {
    id: r.id,
    title: r.title,
    description: r.description ?? undefined,
    agentId: r.agent_id ?? undefined,
    nodes,
    edges,
    strokes: safeStrokes(r.strokes),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toRun(r: RunRow): WorkflowRun {
  return {
    id: r.id,
    workflowId: r.workflow_id,
    status: r.status === 'completed' ? 'completed' : 'failed',
    steps: JSON.parse(r.steps) as WorkflowRunStep[],
    inputs: r.inputs ? (JSON.parse(r.inputs) as Record<string, unknown>) : undefined,
    outputs: r.outputs ? (JSON.parse(r.outputs) as Record<string, unknown>) : undefined,
    error: r.error ?? undefined,
    startedAt: r.started_at,
    finishedAt: r.finished_at ?? undefined,
    ms: r.ms ?? undefined,
  };
}

// ===== 入参校验：界面上手改的 JSON 也要挡在最外层 =====

function str(v: unknown, max: number): string | undefined {
  return typeof v === 'string' ? v.slice(0, max) : undefined;
}

function parseVariables(v: unknown, max = 20): WorkflowVariable[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, max).map((raw) => {
    const o = raw as Record<string, unknown>;
    const name = asString(o.name ?? '', 40).trim();
    const type = VALUE_TYPES.has(String(o.type)) ? (String(o.type) as WorkflowValueType) : undefined;
    return {
      name,
      type,
      label: str(o.label, 60),
      required: o.required === true,
      default: str(o.default, 4000),
      source: str(o.source, 200),
      description: str(o.description, 200),
    };
  }).filter((v2) => v2.name);
}

function parseConditions(v: unknown): WorkflowCondition[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 10)
    .map((raw) => {
      const o = raw as Record<string, unknown>;
      const op = CONDITION_OPS.has(String(o.op)) ? (String(o.op) as WorkflowCondition['op']) : 'eq';
      return { left: str(o.left, 4000) ?? '', op, right: str(o.right, 4000) };
    })
    .filter((c) => c.left !== '');
}

function parseBranches(v: unknown): WorkflowBranch[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 8).map((raw, i) => {
    const o = raw as Record<string, unknown>;
    return {
      id: asString(o.id ?? '', 40).trim() || `b${i + 1}`,
      label: str(o.label, 60),
      logic: o.logic === 'or' ? 'or' : 'and',
      conditions: parseConditions(o.conditions),
    };
  });
}

function parseData(v: unknown): WorkflowNodeData {
  if (!v || typeof v !== 'object') return {};
  const o = v as Record<string, unknown>;
  const data: WorkflowNodeData = {};
  if (o.inputs !== undefined) data.inputs = parseVariables(o.inputs);
  if (o.codeInputs !== undefined) data.codeInputs = parseVariables(o.codeInputs);
  if (o.codeOutputs !== undefined) data.codeOutputs = parseVariables(o.codeOutputs);
  const prompt = str(o.prompt, 20_000);
  if (prompt !== undefined) data.prompt = prompt;
  const system = str(o.system, 4000);
  if (system !== undefined) data.system = system;
  const model = str(o.model, 80);
  if (model !== undefined) data.model = model;
  if (o.temperature !== undefined) {
    const n = Number(o.temperature);
    if (Number.isFinite(n)) data.temperature = Math.min(2, Math.max(0, n));
  }
  const code = str(o.code, 20_000);
  if (code !== undefined) data.code = code;
  if (o.branches !== undefined) data.branches = parseBranches(o.branches);
  const template = str(o.template, 20_000);
  if (template !== undefined) data.template = template;
  if (Array.isArray(o.aggregate)) data.aggregate = o.aggregate.slice(0, 30).map((x) => String(x).slice(0, 4000));
  const separator = str(o.separator, 40);
  if (separator !== undefined) data.separator = separator;
  const ask = str(o.ask, 4000);
  if (ask !== undefined) data.ask = ask;
  if (o.formType === 'text' || o.formType === 'approve') data.formType = o.formType;
  const agentId = str(o.agentId, 80);
  if (agentId !== undefined) data.agentId = agentId;
  const query = str(o.query, 4000);
  if (query !== undefined) data.query = query;
  if (o.topK !== undefined) {
    const n = Number(o.topK);
    if (Number.isFinite(n)) data.topK = Math.min(20, Math.max(1, Math.round(n)));
  }
  if (o.scoreThreshold !== undefined) {
    const n = Number(o.scoreThreshold);
    if (Number.isFinite(n)) data.scoreThreshold = Math.max(0, n);
  }
  if (Array.isArray(o.endOutputs)) {
    data.endOutputs = o.endOutputs.slice(0, 20).map((raw) => {
      const e = raw as Record<string, unknown>;
      return { name: asString(e.name ?? '', 60).trim(), value: str(e.value, 20_000) ?? '' };
    }).filter((x) => x.name);
  }
  const path2 = str(o.path, 500);
  if (path2 !== undefined) data.path = path2;
  if (o.errorStrategy === 'continue' || o.errorStrategy === 'terminate') data.errorStrategy = o.errorStrategy;
  if (o.timeoutSec !== undefined) {
    const n = Number(o.timeoutSec);
    if (Number.isFinite(n)) data.timeoutSec = Math.min(3600, Math.max(1, Math.round(n)));
  }
  if (o.retry !== undefined) {
    const n = Number(o.retry);
    if (Number.isFinite(n)) data.retry = Math.min(3, Math.max(0, Math.round(n)));
  }
  const text = str(o.text, 20_000);
  if (text !== undefined) data.text = text;
  const color = str(o.color, 20);
  if (color !== undefined) data.color = color;
  if (o.shape === 'rect' || o.shape === 'ellipse') data.shape = o.shape;
  return data;
}

function parseNodes(v: unknown): WorkflowNode[] {
  if (!Array.isArray(v)) throw new Error('nodes 必须是数组');
  if (v.length > MAX_NODES) throw new Error(`节点太多了（上限 ${MAX_NODES}）`);
  const seen = new Set<string>();
  return v.map((raw) => {
    const n = raw as Record<string, unknown>;
    const id = asString(n.id ?? '', 80);
    if (!id || seen.has(id)) throw new Error(`节点 id 非法或重复：${id || '空'}`);
    seen.add(id);
    const kind = asString(n.kind ?? '', 20) as WorkflowNodeKind;
    if (!KINDS.has(kind)) throw new Error(`未知节点类型：${kind}（可用类型见节点面板）`);
    const x = Number(n.x);
    const y = Number(n.y);
    return {
      id,
      kind,
      x: Number.isFinite(x) ? x : 0,
      y: Number.isFinite(y) ? y : 0,
      title: asOptionalString(n.title, 120),
      desc: asOptionalString(n.desc, 500),
      data: parseData(n.data),
    };
  });
}

function parseEdges(v: unknown, nodes: WorkflowNode[]): WorkflowEdge[] {
  if (!Array.isArray(v)) throw new Error('edges 必须是数组');
  const ids = new Set(nodes.map((n) => n.id));
  const out: WorkflowEdge[] = [];
  for (const raw of v.slice(0, 600)) {
    const e = raw as Record<string, unknown>;
    const from = asString(e.from ?? '', 80);
    const to = asString(e.to ?? '', 80);
    if (!ids.has(from) || !ids.has(to)) throw new Error(`连线指向不存在的节点：${from} → ${to}`);
    if (from === to) throw new Error('不能把节点连到自己');
    const sourceHandle = asOptionalString(e.sourceHandle, 40);
    out.push({ id: asString(e.id ?? '', 80) || `e-${from}-${to}`, from, to, ...(sourceHandle ? { sourceHandle } : {}) });
  }
  return out;
}
