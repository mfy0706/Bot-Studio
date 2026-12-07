// 工作流执行引擎（变量池模型，按 Dify 的跑法重写）：
//   · 节点产出写进变量池；下游用 {{#节点id.字段#}} 取值
//   · 条件节点按分支端口（sourceHandle）激活下游，没被激活的节点标 skipped 并继续
//   · 节点级超时 / 重试 / 出错策略（terminate 或 continue）
//   · 代码节点在 node:vm 沙箱里跑：拿不到 require/process/网络，禁用 eval/Function，超时强杀
import vm from 'node:vm';
import type {
  Workflow,
  WorkflowCondition,
  WorkflowEdge,
  WorkflowNode,
  WorkflowRun,
  WorkflowRunStep,
  WorkflowVariable,
} from '../../shared/types.js';
import { newId, now } from '../../shared/utils.js';

const RUNNABLE = new Set<string>([
  'start',
  'llm',
  'code',
  'if-else',
  'template',
  'variable-aggregator',
  'human-input',
  'knowledge-retrieval',
  'end',
]);

export function isRunnableNode(kind: string): boolean {
  return RUNNABLE.has(kind);
}

const MAX_STEPS = 300;
const MAX_STEP_TEXT = 20_000;
const REF_RE = /\{\{#\s*([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\s*#\}\}/g;

export interface ModelRequest {
  prompt: string;
  system?: string;
  model?: string;
  temperature?: number;
  signal?: AbortSignal;
}

export interface KnowledgeHit {
  title: string;
  body: string;
  score?: number;
}

export interface WorkflowEngineDeps {
  /** 调一次模型 */
  complete: (req: ModelRequest) => Promise<string>;
  /** 把结果写到文件（相对助手工作区或绝对路径），返回写入位置 */
  writeOutput: (target: string, text: string) => string;
  /** 人工确认（接现有审批/提问）；返回答案，null = 没答 */
  askHuman?: (req: {
    agentId?: string;
    title: string;
    question: string;
    options?: string[];
    timeoutMs?: number;
  }) => Promise<string | null>;
  /** 检索某个助手工作区的知识库 */
  searchKnowledge?: (agentId: string, query: string, topK: number) => KnowledgeHit[];
  /** 没单独指定助手时用谁 */
  defaultAgentId?: () => string | undefined;
}

export type WorkflowRunEvent =
  | { type: 'node-start'; runId: string; nodeId: string }
  | { type: 'node-end'; runId: string; nodeId: string; step: WorkflowRunStep }
  | { type: 'run-end'; runId: string; run: WorkflowRun };

export interface RunWorkflowOptions {
  inputs?: Record<string, unknown>;
  signal?: AbortSignal;
  maxSteps?: number;
  onEvent?: (e: WorkflowRunEvent) => void;
}

interface NodeContext {
  deps: WorkflowEngineDeps;
  pool: Map<string, Record<string, unknown>>;
  runInputs: Record<string, unknown>;
  signal?: AbortSignal;
  defaultAgentId?: string;
}

interface NodeResult {
  output: Record<string, unknown>;
  handle?: string;
  text?: string;
  /** 给调试面板看的"实际输入"（比如渲染后的提示词），没给就用上游输出快照 */
  input?: string;
}

/** 把任意值变成给人看的文本 */
export function valueToText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

function clipText(s: string): string {
  return s.length > MAX_STEP_TEXT ? `${s.slice(0, MAX_STEP_TEXT)}\n…（已截断）` : s;
}

function toTyped(raw: string, type?: WorkflowVariable['type']): unknown {
  switch (type) {
    case 'number': {
      const n = Number(raw);
      return Number.isFinite(n) ? n : raw;
    }
    case 'boolean':
      return raw === 'true' || raw === '1' || raw === '是';
    case 'object':
    case 'array':
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return raw;
      }
    default:
      return raw;
  }
}

function lookup(pool: Map<string, Record<string, unknown>>, nodeId: string, field: string): unknown {
  return pool.get(nodeId)?.[field];
}

/** 渲染模板里的所有 {{#节点id.字段#}} */
export function renderTemplate(tpl: string, pool: Map<string, Record<string, unknown>>): string {
  if (!tpl) return '';
  return tpl.replace(REF_RE, (_all, nodeId: string, field: string) => valueToText(lookup(pool, nodeId, field)));
}

/** 整串就是一个引用时保留原值类型，否则当模板渲染 */
export function resolveExpr(expr: string, pool: Map<string, Record<string, unknown>>): unknown {
  const m = /^\s*\{\{#\s*([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\s*#\}\}\s*$/.exec(expr ?? '');
  if (m) return lookup(pool, m[1], m[2]);
  return renderTemplate(expr ?? '', pool);
}

function asNumber(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(valueToText(v).trim());
  return Number.isFinite(n) ? n : null;
}

export function evalCondition(c: WorkflowCondition, pool: Map<string, Record<string, unknown>>): boolean {
  const left = resolveExpr(c.left ?? '', pool);
  const right = c.right === undefined ? '' : resolveExpr(c.right, pool);
  const ls = valueToText(left);
  const rs = valueToText(right);
  switch (c.op) {
    case 'empty':
      return ls.trim() === '';
    case 'not-empty':
      return ls.trim() !== '';
    case 'eq':
    case 'is':
      return ls === rs;
    case 'neq':
    case 'is-not':
      return ls !== rs;
    case 'contains':
      return ls.includes(rs);
    case 'not-contains':
      return !ls.includes(rs);
    case 'starts-with':
      return ls.startsWith(rs);
    case 'ends-with':
      return ls.endsWith(rs);
    case 'gt': {
      const a = asNumber(left);
      const b = asNumber(right);
      return a !== null && b !== null && a > b;
    }
    case 'gte': {
      const a = asNumber(left);
      const b = asNumber(right);
      return a !== null && b !== null && a >= b;
    }
    case 'lt': {
      const a = asNumber(left);
      const b = asNumber(right);
      return a !== null && b !== null && a < b;
    }
    case 'lte': {
      const a = asNumber(left);
      const b = asNumber(right);
      return a !== null && b !== null && a <= b;
    }
    default:
      return false;
  }
}

/** 沙箱里跑代码：没有 require/process/网络；禁 eval 与 Function；超时由 vm 强杀 */
function runInSandbox(code: string, inputs: Record<string, unknown>, timeoutMs: number): unknown {
  const sandbox: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  sandbox.inputs = inputs;
  sandbox.console = { log: () => {}, info: () => {}, warn: () => {}, error: () => {} };
  const context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
  const script = new vm.Script(`(function(){"use strict";\n${code}\n})()`, { filename: 'workflow-code.js' });
  return script.runInContext(context, { timeout: timeoutMs });
}

async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  void promise.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 节点输出的默认超时（秒） */
function defaultTimeoutSec(kind: string): number {
  if (kind === 'llm') return 180;
  if (kind === 'code') return 15;
  if (kind === 'human-input') return 600;
  return 60;
}

function edgeActive(e: WorkflowEdge, sourceKind: string | undefined, handles: Map<string, string>): boolean {
  if (sourceKind !== 'if-else') return true;
  const taken = handles.get(e.from) ?? 'else';
  return (e.sourceHandle ?? 'else') === taken;
}

async function runNode(node: WorkflowNode, ctx: NodeContext): Promise<NodeResult> {
  const d = node.data ?? {};
  const timeoutMs = Math.max(1, d.timeoutSec ?? defaultTimeoutSec(node.kind)) * 1000;

  switch (node.kind) {
    case 'start': {
      return { output: { ...ctx.runInputs }, text: valueToText(ctx.runInputs) };
    }

    case 'template': {
      const text = renderTemplate(d.template ?? '', ctx.pool);
      return { output: { text }, text };
    }

    case 'llm': {
      const prompt = renderTemplate(d.prompt ?? '', ctx.pool).trim();
      if (!prompt) throw new Error('没有填提示词');
      const system = renderTemplate(d.system ?? '', ctx.pool).trim();
      const text = await withTimeout(
        ctx.deps.complete({ prompt, system: system || undefined, model: d.model || undefined, temperature: d.temperature, signal: ctx.signal }),
        timeoutMs,
        `模型调用超时（${Math.round(timeoutMs / 1000)}s）`,
      );
      if (!text) throw new Error('模型没有返回内容');
      return { output: { text }, text, input: system ? `【系统】${system}\n\n【用户】${prompt}` : prompt };
    }

    case 'code': {
      const inputs: Record<string, unknown> = {};
      for (const v of d.codeInputs ?? []) {
        if (!v?.name) continue;
        inputs[v.name] = v.source !== undefined ? resolveExpr(v.source, ctx.pool) : toTyped(v.default ?? '', v.type);
      }
      const code = String(d.code ?? '').trim();
      if (!code) throw new Error('代码节点没有填代码');
      let out: unknown;
      try {
        out = runInSandbox(code, inputs, timeoutMs);
      } catch (e) {
        const msg = (e as Error).message;
        if (/Script execution timed out/.test(msg)) throw new Error(`代码执行超时（${Math.round(timeoutMs / 1000)}s）`);
        throw new Error(`代码执行失败：${msg}`);
      }
      if (out && typeof (out as { then?: unknown }).then === 'function') {
        out = await withTimeout(out as Promise<unknown>, timeoutMs, `代码执行超时（${Math.round(timeoutMs / 1000)}s）`);
      }
      if (!out || typeof out !== 'object' || Array.isArray(out)) {
        throw new Error('代码必须 return 一个对象，例如 { result: 1 }');
      }
      const raw = out as Record<string, unknown>;
      const output: Record<string, unknown> = {};
      const declared = (d.codeOutputs ?? []).filter((v) => v?.name);
      if (declared.length) {
        for (const v of declared) output[v.name] = raw[v.name] === undefined ? null : raw[v.name];
      } else {
        for (const [k, v] of Object.entries(raw)) output[k] = v;
      }
      return { output, text: valueToText(output), input: valueToText(inputs) };
    }

    case 'if-else': {
      const branches = d.branches ?? [];
      for (const b of branches) {
        const conds = b.conditions ?? [];
        const ok = conds.length
          ? b.logic === 'or'
            ? conds.some((c) => evalCondition(c, ctx.pool))
            : conds.every((c) => evalCondition(c, ctx.pool))
          : false;
        if (ok) return { output: { result: b.id }, handle: b.id, text: b.label || b.id };
      }
      return { output: { result: 'else' }, handle: 'else', text: 'else' };
    }

    case 'variable-aggregator': {
      const parts = (d.aggregate ?? []).map((ref) => valueToText(resolveExpr(ref, ctx.pool)));
      const text = parts.filter((p) => p !== '').join(d.separator ?? '\n\n');
      return { output: { text }, text };
    }

    case 'human-input': {
      if (!ctx.deps.askHuman) throw new Error('当前环境没有接入人工确认');
      const question = renderTemplate(d.ask ?? '', ctx.pool).trim() || '请确认是否继续';
      const options = d.formType === 'approve' ? ['同意', '拒绝'] : undefined;
      const answer = await ctx.deps.askHuman({
        agentId: d.agentId || ctx.defaultAgentId,
        title: node.title || '人工确认',
        question,
        options,
        timeoutMs,
      });
      if (answer === null || answer === undefined) throw new Error('人工确认超时或没人回答');
      const output: Record<string, unknown> = { text: answer };
      if (d.formType === 'approve') output.approved = answer.includes('同意');
      return { output, text: answer };
    }

    case 'knowledge-retrieval': {
      if (!ctx.deps.searchKnowledge) throw new Error('当前环境没有接入知识库检索');
      const agentId = d.agentId || ctx.defaultAgentId;
      if (!agentId) throw new Error('知识库节点要选一位助手（用它的知识库）');
      const query = renderTemplate(d.query ?? '', ctx.pool).trim();
      if (!query) throw new Error('没有填检索内容');
      const topK = Math.min(20, Math.max(1, d.topK ?? 5));
      const threshold = Number(d.scoreThreshold ?? 0) || 0;
      const hits = ctx.deps
        .searchKnowledge(agentId, query, topK)
        .filter((h) => (h.score ?? 1) >= threshold)
        .slice(0, topK);
      const text = hits.map((h, i) => `${i + 1}. ${h.title}\n${h.body}`).join('\n\n');
      return { output: { text, records: hits }, text, input: query };
    }

    case 'end': {
      const outputs: Record<string, unknown> = {};
      for (const o of d.endOutputs ?? []) {
        if (!o?.name) continue;
        outputs[o.name] = resolveExpr(o.value ?? '', ctx.pool);
      }
      const declared = (d.endOutputs ?? []).filter((o) => o?.name);
      const text =
        declared.length === 1
          ? valueToText(outputs[declared[0].name])
          : Object.entries(outputs)
              .map(([k, v]) => `${k}: ${valueToText(v)}`)
              .join('\n\n') || valueToText(outputs);
      const target = (d.path ?? '').trim();
      if (target) {
        const where = ctx.deps.writeOutput(target, text);
        return { output: outputs, text: `${text}\n\n（已写入 ${where}）` };
      }
      return { output: outputs, text };
    }

    default:
      throw new Error(`节点类型「${node.kind}」不能执行`);
  }
}

/** 起点输入：按 start 节点声明的变量取值；必填缺失直接报错 */
function resolveRunInputs(nodes: WorkflowNode[], provided: Record<string, unknown>): Record<string, unknown> {
  const start = nodes.find((n) => n.kind === 'start');
  const declared = start?.data?.inputs ?? [];
  if (!declared.length) return { ...provided };
  const out: Record<string, unknown> = {};
  const missing: string[] = [];
  for (const v of declared) {
    if (!v?.name) continue;
    const raw = provided[v.name];
    if (raw === undefined || raw === null || raw === '') {
      if (v.default !== undefined && v.default !== '') {
        out[v.name] = toTyped(v.default, v.type);
      } else if (v.required) {
        missing.push(v.label || v.name);
      } else {
        out[v.name] = toTyped('', v.type);
      }
    } else {
      out[v.name] = typeof raw === 'string' ? toTyped(raw, v.type) : raw;
    }
  }
  if (missing.length) throw new Error(`起点必填变量没填：${missing.join('、')}`);
  for (const [k, v] of Object.entries(provided)) {
    if (!(k in out)) out[k] = v;
  }
  return out;
}

/**
 * 执行整张图。返回每一步的状态、输入快照、输出与耗时，失败不吞。
 * 节点顺序：等所有上游有结论后再跑；没有被任何有效分支激活的节点标 skipped。
 */
export async function executeWorkflow(wf: Workflow, deps: WorkflowEngineDeps, opts: RunWorkflowOptions = {}): Promise<WorkflowRun> {
  const runId = newId('run');
  const startedAt = now();
  const t0 = Date.now();
  const nodes = wf.nodes.filter((n) => isRunnableNode(n.kind));
  if (!nodes.length) throw new Error('工作流里没有能执行的节点（只有便签/文本/形状）');
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const edges = wf.edges.filter((e) => nodeById.has(e.from) && nodeById.has(e.to));
  const incoming = new Map<string, WorkflowEdge[]>();
  for (const n of nodes) incoming.set(n.id, []);
  for (const e of edges) incoming.get(e.to)?.push(e);

  const runInputs = resolveRunInputs(nodes, opts.inputs ?? {});
  const pool = new Map<string, Record<string, unknown>>();
  const handles = new Map<string, string>();
  const settled = new Set<string>();
  const steps: WorkflowRunStep[] = [];
  const maxSteps = Math.min(MAX_STEPS, Math.max(1, opts.maxSteps ?? MAX_STEPS));
  const defaultAgentId = wf.agentId || deps.defaultAgentId?.();

  let terminalError: string | undefined;

  for (;;) {
    if (opts.signal?.aborted) {
      terminalError = '已取消';
      break;
    }
    if (steps.filter((s) => s.status !== 'skipped').length >= maxSteps) {
      terminalError = `执行步数超过上限（${maxSteps}），可能有死循环`;
      break;
    }
    const ready = nodes.filter((n) => !settled.has(n.id) && (incoming.get(n.id) ?? []).every((e) => settled.has(e.from)));
    if (!ready.length) {
      const pending = nodes.filter((n) => !settled.has(n.id));
      if (pending.length) terminalError = '图里有环（连线绕回来了），剩下的节点永远等不到上游，无法执行';
      break;
    }
    const node = ready[0];
    const ins = incoming.get(node.id) ?? [];
    const activeIn = ins.filter((e) => {
      if (!pool.has(e.from) || !settled.has(e.from)) return false;
      if (steps.some((s) => s.nodeId === e.from && s.status === 'skipped')) return false;
      return edgeActive(e, nodeById.get(e.from)?.kind, handles);
    });

    if (ins.length > 0 && activeIn.length === 0) {
      settled.add(node.id);
      steps.push({
        nodeId: node.id,
        kind: node.kind,
        status: 'skipped',
        title: node.title,
        error: '这条分支没被选中，跳过',
        ms: 0,
      });
      continue;
    }

    const inputSnapshot =
      activeIn
        .map((e) => {
          const src = pool.get(e.from) ?? {};
          return `${e.from}${e.sourceHandle ? `(${e.sourceHandle})` : ''}: ${valueToText(src)}`;
        })
        .join('\n') || undefined;

    opts.onEvent?.({ type: 'node-start', runId, nodeId: node.id });
    const nt = Date.now();
    const retry = Math.min(3, Math.max(0, node.data?.retry ?? 0));
    let lastError = '';
    let succeeded = false;

    for (let attempt = 0; attempt <= retry; attempt += 1) {
      try {
        const res = await runNode(node, { deps, pool, runInputs, signal: opts.signal, defaultAgentId });
        pool.set(node.id, res.output);
        if (res.handle) handles.set(node.id, res.handle);
        const step: WorkflowRunStep = {
          nodeId: node.id,
          kind: node.kind,
          status: 'ok',
          title: node.title,
          branch: res.handle,
          input: res.input !== undefined ? clipText(res.input) : inputSnapshot ? clipText(inputSnapshot) : undefined,
          output: clipText(res.text ?? valueToText(res.output)),
          ms: Date.now() - nt,
        };
        steps.push(step);
        opts.onEvent?.({ type: 'node-end', runId, nodeId: node.id, step });
        succeeded = true;
        break;
      } catch (e) {
        lastError = (e as Error).message || String(e);
        if (opts.signal?.aborted) break;
      }
    }

    settled.add(node.id);

    if (!succeeded) {
      const step: WorkflowRunStep = {
        nodeId: node.id,
        kind: node.kind,
        status: 'error',
        title: node.title,
        input: inputSnapshot ? clipText(inputSnapshot) : undefined,
        error: lastError,
        ms: Date.now() - nt,
      };
      steps.push(step);
      opts.onEvent?.({ type: 'node-end', runId, nodeId: node.id, step });
      const strategy = node.data?.errorStrategy ?? 'terminate';
      if (strategy === 'continue' && node.kind !== 'start') {
        pool.set(node.id, {});
        continue;
      }
      terminalError = `「${node.title || node.id}」失败：${lastError}`;
      break;
    }
  }

  // 没跑到的节点也列出来，便于一眼看出是失败了还是被跳过了
  for (const n of nodes) {
    if (settled.has(n.id)) continue;
    steps.push({
      nodeId: n.id,
      kind: n.kind,
      status: 'skipped',
      title: n.title,
      error: terminalError ? '未执行（前面的节点失败）' : '未执行',
      ms: 0,
    });
  }

  const endOutputs: Record<string, unknown> = {};
  for (const n of nodes) {
    if (n.kind !== 'end') continue;
    const out = pool.get(n.id);
    if (out) Object.assign(endOutputs, out);
  }
  let outputs: Record<string, unknown> = endOutputs;
  if (!Object.keys(outputs).length) {
    const lastOk = [...steps].reverse().find((s) => s.status === 'ok');
    if (lastOk) outputs = pool.get(lastOk.nodeId) ?? {};
  }

  const run: WorkflowRun = {
    id: runId,
    workflowId: wf.id,
    status: terminalError ? 'failed' : 'completed',
    inputs: runInputs,
    outputs,
    steps,
    error: terminalError,
    startedAt,
    finishedAt: now(),
    ms: Date.now() - t0,
  };
  opts.onEvent?.({ type: 'run-end', runId, run });
  return run;
}
