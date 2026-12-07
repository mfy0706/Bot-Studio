// 工作流引擎的单元测试：分支、变量渲染、代码沙箱、错误策略、环、必填输入。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Workflow, WorkflowEdge, WorkflowNode } from '../shared/types.js';
import { executeWorkflow, type WorkflowEngineDeps } from './workflow/engine.js';

function makeDeps(over: Partial<WorkflowEngineDeps> = {}): WorkflowEngineDeps {
  return {
    complete: async ({ prompt }) => `模型回复：${prompt.slice(0, 40)}`,
    writeOutput: (target) => target,
    ...over,
  };
}

function graph(nodes: WorkflowNode[], edges: WorkflowEdge[]): Workflow {
  return { id: 'wf-test', title: '测试', nodes, edges, strokes: [], createdAt: '', updatedAt: '' };
}

const node = (id: string, kind: WorkflowNode['kind'], data: WorkflowNode['data'], title?: string): WorkflowNode => ({
  id,
  kind,
  x: 0,
  y: 0,
  title,
  data,
});

const edge = (from: string, to: string, sourceHandle?: string): WorkflowEdge => ({
  id: `e-${from}-${to}-${sourceHandle ?? 'x'}`,
  from,
  to,
  ...(sourceHandle ? { sourceHandle } : {}),
});

test('分支：条件命中走对应端口，另一条分支标 skipped；变量引用能取到上游输出', async () => {
  const wf = graph(
    [
      node('start', 'start', { inputs: [{ name: 'topic', type: 'string', required: true }] }),
      node('t1', 'template', { template: '关于{{#start.topic#}}的报告' }),
      node('c1', 'if-else', {
        branches: [{ id: 'long', conditions: [{ left: '{{#t1.text#}}', op: 'contains', right: '长' }] }],
      }),
      node('yes', 'template', { template: '长文：{{#t1.text#}}' }),
      node('no', 'template', { template: '短文：{{#t1.text#}}' }),
      node('agg', 'variable-aggregator', { aggregate: ['{{#yes.text#}}', '{{#no.text#}}'], separator: ' | ' }),
      node('end', 'end', { endOutputs: [{ name: 'result', value: '{{#agg.text#}}' }] }),
    ],
    [
      edge('start', 't1'),
      edge('t1', 'c1'),
      edge('c1', 'yes', 'long'),
      edge('c1', 'no', 'else'),
      edge('yes', 'agg'),
      edge('no', 'agg'),
      edge('agg', 'end'),
    ],
  );

  const r1 = await executeWorkflow(wf, makeDeps(), { inputs: { topic: '长篇故事' } });
  assert.equal(r1.status, 'completed', r1.error);
  assert.match(String(r1.outputs?.result), /长文：关于长篇故事的报告/);
  assert.doesNotMatch(String(r1.outputs?.result), /短文/);
  assert.equal(r1.steps.find((s) => s.nodeId === 'no')?.status, 'skipped');
  assert.equal(r1.steps.find((s) => s.nodeId === 'yes')?.status, 'ok');

  const r2 = await executeWorkflow(wf, makeDeps(), { inputs: { topic: '短篇故事' } });
  assert.equal(r2.status, 'completed', r2.error);
  assert.match(String(r2.outputs?.result), /短文：关于短篇故事的报告/);
  assert.equal(r2.steps.find((s) => s.nodeId === 'yes')?.status, 'skipped');

  await assert.rejects(() => executeWorkflow(wf, makeDeps(), { inputs: {} }), /必填变量没填/);
});

test('代码节点：能算结果；沙箱里没有 process/require，eval/Function 被禁；死循环被超时强杀', async () => {
  const wf = graph(
    [
      node('start', 'start', { inputs: [{ name: 'n', type: 'number', required: true }] }),
      node('code', 'code', {
        codeInputs: [{ name: 'n', source: '{{#start.n#}}' }],
        code: 'return { doubled: Number(inputs.n) * 2, hasProcess: typeof process !== "undefined", hasRequire: typeof require !== "undefined" };',
        codeOutputs: [{ name: 'doubled' }, { name: 'hasProcess' }, { name: 'hasRequire' }],
      }),
      node('end', 'end', {
        endOutputs: [
          { name: 'doubled', value: '{{#code.doubled#}}' },
          { name: 'hasProcess', value: '{{#code.hasProcess#}}' },
          { name: 'hasRequire', value: '{{#code.hasRequire#}}' },
        ],
      }),
    ],
    [edge('start', 'code'), edge('code', 'end')],
  );
  const r = await executeWorkflow(wf, makeDeps(), { inputs: { n: '21' } });
  assert.equal(r.status, 'completed', r.error);
  assert.equal(r.outputs?.doubled, 42);
  assert.equal(r.outputs?.hasProcess, false, '沙箱里不该有 process');
  assert.equal(r.outputs?.hasRequire, false, '沙箱里不该有 require');

  const evalWf = graph(
    [node('c', 'code', { code: 'return { v: eval("1+1") };', codeOutputs: [{ name: 'v' }] })],
    [],
  );
  const evalRun = await executeWorkflow(evalWf, makeDeps(), {});
  assert.equal(evalRun.status, 'failed');
  assert.match(evalRun.error ?? '', /代码执行失败/);

  const fnWf = graph([node('c', 'code', { code: 'return { v: Function("return 1")() };', codeOutputs: [{ name: 'v' }] })], []);
  const fnRun = await executeWorkflow(fnWf, makeDeps(), {});
  assert.equal(fnRun.status, 'failed', 'Function 构造器必须被禁');

  const loopWf = graph([node('c', 'code', { code: 'while (true) {}', timeoutSec: 1 })], []);
  const loopRun = await executeWorkflow(loopWf, makeDeps(), {});
  assert.equal(loopRun.status, 'failed');
  assert.match(loopRun.error ?? '', /超时/);
});

test('出错策略：continue 记下错误继续跑后面的节点；terminate 直接停', async () => {
  const bad = 'throw new Error("这步坏了")';
  const wf = graph(
    [
      node('a', 'template', { template: '甲' }),
      node('b', 'code', { code: bad, errorStrategy: 'continue' }),
      node('c', 'template', { template: '丙' }),
    ],
    [edge('a', 'b'), edge('b', 'c')],
  );
  const r = await executeWorkflow(wf, makeDeps(), {});
  assert.equal(r.status, 'completed');
  assert.equal(r.steps.find((s) => s.nodeId === 'b')?.status, 'error');
  assert.equal(r.steps.find((s) => s.nodeId === 'c')?.status, 'ok');

  const wf2 = graph(
    [
      node('a', 'template', { template: '甲' }),
      node('b', 'code', { code: bad }),
      node('c', 'template', { template: '丙' }),
    ],
    [edge('a', 'b'), edge('b', 'c')],
  );
  const r2 = await executeWorkflow(wf2, makeDeps(), {});
  assert.equal(r2.status, 'failed');
  assert.match(r2.error ?? '', /这步坏了/);
  assert.equal(r2.steps.find((s) => s.nodeId === 'c')?.status, 'skipped');
});

test('有环的图明确报错；人工确认节点能拿到回答', async () => {
  const cyc = graph(
    [node('a', 'template', { template: 'a' }), node('b', 'template', { template: 'b' })],
    [edge('a', 'b'), edge('b', 'a')],
  );
  const cycRun = await executeWorkflow(cyc, makeDeps(), {});
  assert.equal(cycRun.status, 'failed');
  assert.match(cycRun.error ?? '', /有环/);

  const human = graph(
    [
      node('h', 'human-input', { ask: '继续吗？', formType: 'approve' }),
      node('end', 'end', { endOutputs: [{ name: 'answer', value: '{{#h.text#}}' }] }),
    ],
    [edge('h', 'end')],
  );
  const r = await executeWorkflow(human, makeDeps({ askHuman: async () => '同意' }), {});
  assert.equal(r.status, 'completed', r.error);
  assert.equal(r.outputs?.answer, '同意');
});

test('知识库节点用注入的检索结果拼上下文；模型节点收到渲染后的提示词', async () => {
  const wf = graph(
    [
      node('k', 'knowledge-retrieval', { agentId: 'a1', query: '退款', topK: 2 }),
      node('llm', 'llm', { prompt: '请根据资料回答：\n{{#k.text#}}' }),
      node('end', 'end', { endOutputs: [{ name: 'answer', value: '{{#llm.text#}}' }] }),
    ],
    [edge('k', 'llm'), edge('llm', 'end')],
  );
  const asks: string[] = [];
  const r = await executeWorkflow(
    wf,
    makeDeps({
      searchKnowledge: (agentId, query, topK) => {
        assert.equal(agentId, 'a1');
        assert.equal(topK, 2);
        assert.equal(query, '退款');
        return [{ title: '退款政策', body: '7 天内可退', score: 2 }];
      },
      complete: async ({ prompt }) => {
        asks.push(prompt);
        return '7 天内可退';
      },
    }),
    {},
  );
  assert.equal(r.status, 'completed', r.error);
  assert.match(asks[0], /退款政策[\s\S]*7 天内可退/);
  assert.equal(r.outputs?.answer, '7 天内可退');
});
