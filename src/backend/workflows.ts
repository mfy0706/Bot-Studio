// 工作流：一张画布图（节点 + 连线），按拓扑顺序执行。
// 数据模型：节点有类型和字段，边有方向；执行是逐节点传值。
// 这一版真实能跑的节点：文本/提示词/LLM/输出/便签；其余类型（智能体/图片/条件/审批）执行时明确报"未接入"，不假装成功。
import type { Workflow, WorkflowEdge, WorkflowNode, WorkflowRun, WorkflowRunStep, WorkflowStroke } from '../shared/types.js';
import { asOptionalString, asString } from '../shared/utils.js';
import type { Db } from './db.js';

interface WorkflowRow {
  id: string;
  title: string;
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
  error: string | null;
  started_at: string;
}

const KINDS = new Set(['trigger', 'prompt', 'llm', 'agent', 'image', 'condition', 'approval', 'output', 'note', 'text', 'shape']);const RUNNABLE = new Set(['trigger', 'prompt', 'llm', 'output', 'note', 'text']);
const MAX_NODES = 200;
const MAX_OUTPUT = 20_000;

export interface WorkflowDeps {
  db: Db;
  /** 调一次模型（内置 agent 的接口）；未配置时抛明确错误 */
  complete: (prompt: string) => Promise<string>;
  /** 把结果写到文件（相对助手工作区或绝对路径），返回写入位置 */
  writeOutput: (target: string, text: string) => string;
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
 *   目标(prompt) → 第1步(llm) → 第2步(llm) → … → 输出(output)
 * 每个步骤同时连到输出节点，所以输出文件里是各步结果拼起来的全文。
 * 只用了这一版真能跑的类型（prompt/llm/output），不生成"未接入"的节点。
 */
export function pipelineGraph(spec: PipelineSpec): { nodes: WorkflowNode[]; edges: WorkflowEdge[] } {
  const steps = (spec.steps ?? [])
    .filter((s) => s && typeof s.prompt === 'string' && s.prompt.trim())
    .slice(0, 12);
  if (!steps.length) throw new Error('工作流至少要有一个有内容的步骤');
  const nodes: WorkflowNode[] = [];
  const edges: WorkflowEdge[] = [];
  let prev: string | null = null;
  let col = 0;
  if (spec.goal && spec.goal.trim()) {
    nodes.push({ id: 'goal', kind: 'prompt', x: 40, y: 40, title: '目标', fields: { text: spec.goal.trim() } });
    prev = 'goal';
    col = 1;
  }
  const stepIds: string[] = [];
  steps.forEach((s, idx) => {
    const id = `s${idx + 1}`;
    nodes.push({
      id,
      kind: 'llm',
      x: 40 + (col + idx) * 220,
      y: 40,
      title: (s.title ?? '').slice(0, 60) || `第 ${idx + 1} 步`,
      fields: { prompt: s.prompt },
    });
    if (prev) edges.push({ id: `e-${prev}-${id}`, from: prev, to: id });
    prev = id;
    stepIds.push(id);
  });
  nodes.push({
    id: 'out',
    kind: 'output',
    x: 40 + (col + steps.length) * 220,
    y: 40,
    title: '输出',
    fields: { path: (spec.output ?? '').trim() || `${(spec.name || '工作流').replace(/[\\/:*?"<>|]/g, '-')}.md` },
  });
  for (const sid of stepIds) edges.push({ id: `e-${sid}-out`, from: sid, to: 'out' });
  return { nodes, edges };
}

/**
 * 反过来：如果这张画布是 pipelineGraph 摊出来的（目标 → s1..sN → out），把它还原成规格，
 * 助手才能「看一下现状再改」。界面上手工画的复杂画布会返回 null，不硬改别人的图。
 */
export function pipelineSpecOf(wf: Workflow): PipelineSpec | null {
  const nodes = wf.nodes;
  if (!nodes.length) return null;
  if (!nodes.every((n) => n.kind === 'prompt' || n.kind === 'llm' || n.kind === 'output')) return null;
  const out = nodes.find((n) => n.kind === 'output');
  const llms = nodes.filter((n) => n.kind === 'llm').sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
  if (!out || !llms.length) return null;
  if (!llms.every((n, i) => n.id === `s${i + 1}`)) return null;
  const goalNode = nodes.find((n) => n.kind === 'prompt');
  return {
    name: wf.title,
    goal: goalNode?.fields.text,
    steps: llms.map((n) => ({ title: n.title, prompt: n.fields.prompt ?? '' })),
    output: out.fields.path,
  };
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
    this.deps.db.run(
      'INSERT INTO workflows (id, title, nodes, edges, strokes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, title, JSON.stringify(nodes), JSON.stringify(edges), JSON.stringify(strokes), at, at,
    );
    return this.get(id);
  }

  save(id: string, patch: Record<string, unknown>): Workflow {
    const cur = this.get(id);
    const title = patch.title !== undefined ? asString(patch.title, 160).trim() || cur.title : cur.title;
    const nodes = patch.nodes !== undefined ? parseNodes(patch.nodes) : cur.nodes;
    const edges = patch.edges !== undefined ? parseEdges(patch.edges, nodes) : cur.edges;
    const strokes = patch.strokes !== undefined ? safeStrokes(JSON.stringify(patch.strokes)) : cur.strokes;
    this.deps.db.run(
      'UPDATE workflows SET title = ?, nodes = ?, edges = ?, strokes = ?, updated_at = ? WHERE id = ?',
      title, JSON.stringify(nodes), JSON.stringify(edges), JSON.stringify(strokes), new Date().toISOString(), id,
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

  /**
   * 运行：按入度为 0 的节点出发、拓扑推进；每个节点拿到"上游输出拼接"作为输入。
   * 失败时把失败节点和原因原样记进 steps，不吞。
   */
  async run(id: string): Promise<WorkflowRun> {
    const wf = this.get(id);
    if (wf.nodes.length === 0) throw new Error('工作流是空的');
    const order = topoSort(wf);
    const outputs = new Map<string, string>();
    const steps: WorkflowRunStep[] = [];
    const startedAt = new Date().toISOString();
    let failed: string | undefined;

    for (const node of order) {
      const t0 = Date.now();
      const input = wf.edges.filter((e) => e.to === node.id).map((e) => outputs.get(e.from) ?? '').filter(Boolean).join('\n');
      try {
        if (!RUNNABLE.has(node.kind)) throw new Error(`节点类型「${kindLabel(node.kind)}」暂未接入（这一版只跑文本/提示词/LLM/输出）`);
        const out = await this.#runNode(node, input);
        outputs.set(node.id, out.output);
        steps.push({ nodeId: node.id, kind: node.kind, status: 'ok', title: node.title, output: clip(out.output), ms: Date.now() - t0 });
      } catch (e) {
        const msg = (e as Error).message;
        failed = msg;
        steps.push({ nodeId: node.id, kind: node.kind, status: 'error', title: node.title, error: msg, ms: Date.now() - t0 });
        break;
      }
    }

    const run: WorkflowRun = {
      id: `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      workflowId: id,
      status: failed ? 'failed' : 'completed',
      steps,
      error: failed,
      startedAt,
    };
    this.deps.db.run(
      'INSERT INTO workflow_runs (id, workflow_id, status, steps, error, started_at) VALUES (?, ?, ?, ?, ?, ?)',
      run.id, id, run.status, JSON.stringify(run.steps), run.error ?? null, run.startedAt,
    );
    return run;
  }

  async #runNode(node: WorkflowNode, input: string): Promise<{ output: string }> {
    const f = node.fields ?? {};
    switch (node.kind) {
      case 'trigger':
        return { output: input };
      case 'text':
      case 'note':
        return { output: f.text ?? '' };
      case 'prompt': {
        const tpl = f.text ?? '';
        return { output: tpl.includes('{{input}}') ? tpl.replaceAll('{{input}}', input) : [input, tpl].filter(Boolean).join('\n\n') };
      }
      case 'llm': {
        const ask = [input, f.prompt ?? ''].filter(Boolean).join('\n\n') || '请根据上下文给出结果。';
        const out = await this.deps.complete(ask);
        return { output: out };
      }
      case 'output': {
        const target = (f.path ?? '').trim();
        if (!target) throw new Error('输出节点没有填目标文件');
        const where = this.deps.writeOutput(target, input);
        return { output: `已写入 ${where}` };
      }
      default:
        throw new Error(`节点类型「${kindLabel(node.kind)}」暂未接入`);
    }
  }
}

function kindLabel(kind: string): string {
  return ({
    agent: '智能体',
    image: '图片',
    condition: '条件',
    approval: '审批',
  } as Record<string, string>)[kind] ?? kind;
}

function clip(s: string): string {
  return s.length > MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT)}\n…（已截断）` : s;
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

function toWorkflow(r: WorkflowRow): Workflow {  return {
    id: r.id,
    title: r.title,
    nodes: JSON.parse(r.nodes) as WorkflowNode[],
    edges: JSON.parse(r.edges) as WorkflowEdge[],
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
    error: r.error ?? undefined,
    startedAt: r.started_at,
  };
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
    const kind = asString(n.kind ?? '', 20) as WorkflowNode['kind'];
    if (!KINDS.has(kind)) throw new Error(`未知节点类型：${kind}`);
    const x = Number(n.x);
    const y = Number(n.y);
    const fields: Record<string, string> = {};
    if (n.fields && typeof n.fields === 'object') {
      for (const [k, val] of Object.entries(n.fields as Record<string, unknown>)) {
        fields[String(k).slice(0, 40)] = String(val ?? '').slice(0, 20_000);
      }
    }
    return {
      id,
      kind,
      x: Number.isFinite(x) ? x : 0,
      y: Number.isFinite(y) ? y : 0,
      title: asOptionalString(n.title, 120),
      fields,
    };
  });
}

function parseEdges(v: unknown, nodes: WorkflowNode[]): WorkflowEdge[] {
  if (!Array.isArray(v)) throw new Error('edges 必须是数组');
  const ids = new Set(nodes.map((n) => n.id));
  const out: WorkflowEdge[] = [];
  for (const raw of v.slice(0, 400)) {
    const e = raw as Record<string, unknown>;
    const from = asString(e.from ?? '', 80);
    const to = asString(e.to ?? '', 80);
    if (!ids.has(from) || !ids.has(to)) throw new Error(`连线指向不存在的节点：${from} → ${to}`);
    if (from === to) throw new Error('不能把节点连到自己');
    out.push({ id: asString(e.id ?? '', 80) || `e-${from}-${to}`, from, to });
  }
  return out;
}

/** 拓扑排序；有环就报错（不静默跳过） */
function topoSort(wf: Workflow): WorkflowNode[] {
  const inDeg = new Map<string, number>();
  const next = new Map<string, string[]>();
  for (const n of wf.nodes) {
    inDeg.set(n.id, 0);
    next.set(n.id, []);
  }
  for (const e of wf.edges) {
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
    next.get(e.from)?.push(e.to);
  }
  const queue = wf.nodes.filter((n) => (inDeg.get(n.id) ?? 0) === 0).map((n) => n.id);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const to of next.get(id) ?? []) {
      const d = (inDeg.get(to) ?? 0) - 1;
      inDeg.set(to, d);
      if (d === 0) queue.push(to);
    }
  }
  if (order.length !== wf.nodes.length) throw new Error('工作流里有环（连线绕回来了），无法按顺序执行');
  const byId = new Map(wf.nodes.map((n) => [n.id, n]));
  return order.map((id) => byId.get(id)!);
}