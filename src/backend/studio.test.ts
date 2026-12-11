// 端到端测试：真实 Studio + 真实 SQLite（临时目录）+ 假的 OpenAI 兼容服务。
// 验证的是行为：工具调用落地、授权层拦下要批的动作、脚本不能代批发布、agent 互发消息、崩溃恢复。
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Studio } from './studio.js';
import { pipelineGraph, pipelineSpecOf } from './workflows.js';

type Script = (body: { messages: Array<{ role: string; content: unknown }> }, model: string) => unknown;
/** 按 agent 名字分路的脚本：system 提示里含「名字」 */
type ByAgent = Record<string, Script[]>;

function fakeModel(script: Script[] | ByAgent): Promise<{ baseUrl: string; requests: unknown[]; close: () => Promise<void> }> {
  const requests: unknown[] = [];
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', async () => {
      if (req.url?.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ data: [{ id: 'fake' }] }));
      }
      if (!req.url?.endsWith('/chat/completions')) {
        res.writeHead(404);
        return res.end('{}');
      }
      const body = JSON.parse(data) as { messages: Array<{ role: string; content: unknown }>; model: string };
      requests.push(body);
      let queue: Script[];
      if (Array.isArray(script)) queue = script;
      else {
        const sys = String(body.messages[0]?.content ?? '');
        const name = Object.keys(script).find((n) => sys.includes(`「${n}」`));
        queue = script[name ?? '_'] ?? [];
      }
      const fn = queue.shift();
      let out: unknown;
      try {
        out = await (fn ? fn(body, body.model) : { content: '脚本用尽' });
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: (e as Error).message } }));
      }
      const message = 'tool_calls' in (out as object) ? out : { role: 'assistant', content: String((out as { content: string }).content) };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ baseUrl: `http://127.0.0.1:${port}/v1`, requests, close: () => new Promise<void>((r) => server.close(() => r())) });
    });
  });
}

const toolCall = (name: string, args: Record<string, unknown>) => ({
  role: 'assistant',
  content: null,
  tool_calls: [{ id: `c${Math.random().toString(36).slice(2, 6)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});

async function waitFor<T>(fn: () => T | undefined | null, what: string, timeoutMs = 8_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${what}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

async function waitForAsync<T>(fn: () => Promise<T | undefined | null>, what: string, timeoutMs = 8_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

let portSeq = 47331;
async function makeStudio(t: TestContext, script: Script[] | ByAgent) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-studio-test-'));
  const legacyBotRoot = path.join(dataDir, 'no-legacy');
  const model = await fakeModel(script);
  const studio = new Studio({ dataDir, legacyBotRoot });
  t.after(async () => {
    await studio.close();
    await model.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await studio.start();
  await studio.handle('settings.set', [{ directBaseUrl: model.baseUrl, directApiKey: 'test-key', directModel: 'fake-model', automationEnabled: true, automationPort: portSeq++ }]);
  return { studio, model, dataDir };
}

test('首次启动不自动建助手；模板可用，按模板创建后才有队友', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-studio-test-'));
  const studio = new Studio({ dataDir, legacyBotRoot: path.join(dataDir, 'none') });
  t.after(async () => {
    await studio.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await studio.start();

  const none = (await studio.handle('agents.list')) as unknown[];
  assert.equal(none.length, 0, '启动时不该自动创建任何助手');

  const tpls = (await studio.handle('templates.list')) as Array<{ id: string; name: string; instructions: string; builtin: boolean }>;
  assert.ok(tpls.length >= 2, '应有内置模板');
  const chief = tpls.find((x) => x.id === 'chief');
  assert.ok(chief, '应有"AI 头头"模板');
  assert.match(chief!.instructions, /实事求是/, '模板应带原来那套规则');

  const created = (await studio.handle('agents.create', [{
    name: '小马助手',
    title: chief!.name,
    description: '按模板建',
    instructions: chief!.instructions,
    access: 'ask',
  }])) as { id: string; name: string };
  assert.equal(created.name, '小马助手', '名字由老板自己起');
  const list = (await studio.handle('agents.list')) as Array<{ id: string }>;
  assert.equal(list.length, 1);
  assert.equal(list[0].id, created.id);
});

test('没配大脑时：投递失败并给出明确原因，不编造回答', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-studio-test-'));
  const studio = new Studio({ dataDir, legacyBotRoot: path.join(dataDir, 'none') });
  t.after(async () => {
    await studio.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await studio.start();
  const created = (await studio.handle('agents.create', [{ name: '测试助手' }])) as { id: string };
  const id = created.id;
  await studio.handle('chat.send', [{ recipientAgentIds: [id], text: '你好' }]);
  const d = await waitFor(() => {
    const x = studio.mailbox.listDeliveries(id)[0];
    // 等终态：running/queued 都还没结算
    return x && ['failed', 'completed', 'interrupted', 'cancelled'].includes(x.status) ? x : undefined;
  }, '投递结算');
  assert.equal(d.status, 'failed');
  assert.match(d.error ?? '', /未配置/);
  const msgs = studio.mailbox.listMessages(id);
  assert.ok(!msgs.some((m) => m.author === 'agent'), '失败时不得伪造 agent 回答');
  assert.ok(msgs.some((m) => m.author === 'system' && /未配置/.test(m.text)), '错误要记进对话');
});

test('本机接口（Ollama / LM Studio）没有密钥也能用：列模型、跑一轮都通', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-studio-test-'));
  const legacyBotRoot = path.join(dataDir, 'no-legacy');
  const model = await fakeModel([() => ({ content: '本机模型答的。' })]);
  const studio = new Studio({ dataDir, legacyBotRoot });
  t.after(async () => {
    await studio.close();
    await model.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await studio.start();
  // 和真实 Ollama 一样：有地址、有模型，但没有密钥
  await studio.handle('settings.set', [{ directBaseUrl: model.baseUrl, directApiKey: '', directModel: 'fake-model' }]);

  const models = (await studio.handle('profiles.models')) as string[];
  assert.deepEqual(models, ['fake'], '没密钥也要能列出模型');

  const agent = (await studio.handle('agents.create', [{ name: '本机助手' }])) as { id: string };
  await studio.handle('chat.send', [{ recipientAgentIds: [agent.id], text: '你好' }]);
  const d = await waitFor(() => studio.mailbox.listDeliveries(agent.id).find((x) => x.status === 'completed' || x.status === 'failed'), '回合结束');
  assert.equal(d.status, 'completed', d.error);
  assert.equal(d.answer, '本机模型答的。');
});

test('服务商选「本地模型」：自动认保存过的本机接口，无密钥也能跑一轮', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-studio-test-'));
  const legacyBotRoot = path.join(dataDir, 'no-legacy');
  const model = await fakeModel([() => ({ content: '本机模型答的。' })]);
  const studio = new Studio({ dataDir, legacyBotRoot });
  t.after(async () => {
    await studio.close();
    await model.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await studio.start();
  // 老板在「其他服务商 → 本地模型」里存了一条本机接口
  await studio.handle('profiles.save', [{ name: 'Ollama（本机）', baseUrl: model.baseUrl, apiKey: '', model: 'fake-model' }]);
  // 建助手时服务商选 local，不手动指定接口
  const agent = (await studio.handle('agents.create', [{ name: '本机助手', provider: 'local', model: 'fake-model' }])) as { id: string };
  await studio.handle('chat.send', [{ recipientAgentIds: [agent.id], text: '你好' }]);
  const d = await waitFor(() => studio.mailbox.listDeliveries(agent.id).find((x) => x.status === 'completed' || x.status === 'failed'), '回合结束');
  assert.equal(d.status, 'completed', d.error);
  assert.equal(d.answer, '本机模型答的。');
});

test('服务商选「本地模型」：没存接口时用设置里的模型服务器地址（局域网 Ollama 这种）', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-studio-test-'));
  const legacyBotRoot = path.join(dataDir, 'no-legacy');
  const model = await fakeModel([() => ({ content: '走模型服务器地址答的。' })]);
  const studio = new Studio({ dataDir, legacyBotRoot });
  t.after(async () => {
    await studio.close();
    await model.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await studio.start();
  // 老板只在「其他模型服务器」里填了地址，没有单独存接口
  await studio.handle('settings.set', [{ modelServers: [model.baseUrl] }]);
  const agent = (await studio.handle('agents.create', [{ name: '本机助手', provider: 'local', model: 'fake-model' }])) as { id: string };
  await studio.handle('chat.send', [{ recipientAgentIds: [agent.id], text: '你好' }]);
  const d = await waitFor(() => studio.mailbox.listDeliveries(agent.id).find((x) => x.status === 'completed' || x.status === 'failed'), '回合结束');
  assert.equal(d.status, 'completed', d.error);
  assert.equal(d.answer, '走模型服务器地址答的。');
});

test('服务商目录里 local 这一行的 id 要真的叫 local（它复用了 direct 的驱动，别被带偏）', async (t) => {
  const { studio } = await makeStudio(t, []);
  const rows = (await studio.handle('providers.catalog', [true])) as Array<{ id: string }>;
  assert.ok(rows.some((r) => r.id === 'local'), '目录里必须有 id=local 的一行');
  assert.equal(rows.filter((r) => r.id === 'direct').length, 1, 'direct 只能出现一次');
});

test('测试按钮：真发一句话，模型有回答才算通', async (t) => {
  const { studio } = await makeStudio(t, [() => ({ content: 'pong' })]);
  const r = (await studio.handle('providers.testModel', [{ provider: 'direct', model: 'fake-model' }])) as { ok: boolean; latencyMs?: number };
  assert.equal(r.ok, true, '模型回了话就算通');
  assert.ok((r.latencyMs ?? -1) >= 0);

  // 模型名留空要明确拒绝，不能假装测过
  await assert.rejects(() => studio.handle('providers.testModel', [{ provider: 'direct', model: '' }]), /先选一个模型/);
});

test('工具调用真落地：写文件在工作区内自动放行，回答落库，证据可查', async (t) => {
  const { studio, model } = await makeStudio(t, [
    () => toolCall('write_file', { path: 'notes/hello.txt', content: 'hi from test' }),
    () => ({ content: '已写入 notes/hello.txt 并核实。' }),
  ]);
  const agent = (await studio.handle('agents.create', [{ name: '程序', access: 'workspace' }])) as { id: string; workspacePath: string };
  await studio.handle('chat.send', [{ recipientAgentIds: [agent.id], text: '写个文件' }]);
  const d = await waitFor(() => studio.mailbox.listDeliveries(agent.id).find((x) => x.status === 'completed' || x.status === 'failed'), '回合结束');
  assert.equal(d.status, 'completed', d.error);
  assert.equal(fs.readFileSync(path.join(agent.workspacePath, 'notes', 'hello.txt'), 'utf8'), 'hi from test');
  assert.equal(d.answer, '已写入 notes/hello.txt 并核实。');
  assert.ok(studio.mailbox.listMessages(agent.id).some((m) => m.author === 'agent' && m.text.includes('核实')));
  const items = studio.runtime.listChatItems(agent.id) as Array<{ kind: string; toolName?: string; toolOk?: boolean }>;
  assert.ok(items.some((i) => i.kind === 'tool' && i.toolName === 'write_file' && i.toolOk === true), '工具调用要有记录');
  assert.equal(model.requests.length, 2);
});

test('授权层：非只读命令要老板批；挂起时回合不结束；批准后才执行', async (t) => {
  const { studio, model } = await makeStudio(t, [
    () => toolCall('run_command', { command: 'node -e "console.log(42)"' }),
    () => ({ content: '命令跑完了' }),
  ]);
  const agent = (await studio.handle('agents.create', [{ name: '程序', access: 'workspace' }])) as { id: string };
  await studio.handle('chat.send', [{ recipientAgentIds: [agent.id], text: '跑个命令' }]);
  const pending = await waitFor(() => studio.attention.list(agent.id)[0], '审批挂起');
  assert.equal(pending.type, 'approval');
  assert.equal(pending.kind, 'command');
  assert.equal(studio.mailbox.listDeliveries(agent.id)[0].status, 'running', '等人批时回合应在进行中');
  // 自动化 API（脚本）对普通命令可以代批
  await studio.handle('settings.set', [{}]);
  const token = studio.automation.token;
  const port = studio.settings.get().automationPort;
  const r = await fetch(`http://127.0.0.1:${port}/v1/pending/${pending.requestId}/respond`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ decision: 'accept' }),
  });
  assert.equal(r.status, 200, await r.text());
  const d = await waitFor(() => studio.mailbox.listDeliveries(agent.id).find((x) => x.status === 'completed'), '批准后完成');
  assert.equal(d.answer, '命令跑完了');
  assert.equal(model.requests.length, 2);
});

test('红线：发布类命令任何档位都要老板本人批，脚本代批被拒', async (t) => {
  const { studio } = await makeStudio(t, [
    () => toolCall('run_command', { command: 'npm publish' }),
    () => ({ content: '发布了' }),
  ]);
  const agent = (await studio.handle('agents.create', [{ name: '程序', access: 'full', allowAutomation: true }])) as { id: string };
  await studio.handle('chat.send', [{ recipientAgentIds: [agent.id], text: '发个版' }]);
  const pending = await waitFor(() => studio.attention.list(agent.id)[0], '审批挂起');
  assert.equal(pending.type, 'approval');
  assert.equal(pending.ownerOnly, true, '发布必须 ownerOnly');
  const port = studio.settings.get().automationPort;
  const r = await fetch(`http://127.0.0.1:${port}/v1/pending/${pending.requestId}/respond`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${studio.automation.token}` },
    body: JSON.stringify({ decision: 'accept' }),
  });
  assert.equal(r.status, 403, '脚本不能代批发布');
  assert.ok(studio.attention.list(agent.id).length === 1, '被拒后事项仍挂起');
  // 老板拒绝 → 工具返回被拒绝，回合结束，命令没有执行
  await studio.handle('pending.respond', [pending.requestId, { decision: 'decline' }]);
  const d = await waitFor(() => studio.mailbox.listDeliveries(agent.id).find((x) => x.status !== 'running' && x.status !== 'starting'), '回合结束');
  assert.equal(d.status, 'completed');
  const items = studio.runtime.listChatItems(agent.id) as Array<{ kind: string; toolOk?: boolean; toolSummary?: string }>;
  assert.ok(items.some((i) => i.kind === 'tool' && i.toolOk === false && /拒绝/.test(i.toolSummary ?? '')), '工具记录应标明被拒绝');
});

test('自动化 API：令牌不对一律 401；agent 未允许脚本时 403', async (t) => {
  const { studio } = await makeStudio(t, []);
  const agent = (await studio.handle('agents.create', [{ name: '封闭', allowAutomation: false }])) as { id: string };
  const port = studio.settings.get().automationPort;
  const bad = await fetch(`http://127.0.0.1:${port}/v1/agents`, { headers: { Authorization: 'Bearer wrong' } });
  assert.equal(bad.status, 401);
  const ok = await fetch(`http://127.0.0.1:${port}/v1/agents`, { headers: { Authorization: `Bearer ${studio.automation.token}` } });
  assert.equal(ok.status, 200);
  const forbidden = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${studio.automation.token}` },
    body: JSON.stringify({ agent: agent.id, text: 'hi' }),
  });
  assert.equal(forbidden.status, 403);
  assert.equal(studio.mailbox.listDeliveries(agent.id).length, 0, '被拒的消息不进队列');
});

test('agent 互发消息：A 派活给 B，B 的回答自动回到 A 的队列', async (t) => {
  const { studio, model } = await makeStudio(t, {
    头头: [
      () => toolCall('send_message', { to: '测试', text: '请检查 README', expects_reply: true }),
      () => ({ content: '已派给测试，等回复' }),
      () => ({ content: '收到测试的回复：README 没有问题' }),
    ],
    测试: [() => ({ content: 'README 检查完毕：没有问题' })],
  });
  const a = (await studio.handle('agents.create', [{ name: '头头' }])) as { id: string };
  const b = (await studio.handle('agents.create', [{ name: '测试' }])) as { id: string };
  await studio.handle('chat.send', [{ recipientAgentIds: [a.id], text: '让测试查一下 README' }]);
  await waitFor(() => studio.mailbox.listDeliveries(b.id).find((d) => d.status === 'completed'), 'B 完成');
  const back = await waitFor(() => studio.mailbox.listDeliveries(a.id).find((d) => d.status === 'completed' && /收到测试的回复/.test(d.answer ?? '')), '回复回到 A', 10_000);
  assert.match(back.answer ?? '', /收到测试的回复/);
  const aMsgs = studio.mailbox.listMessages(a.id);
  assert.ok(aMsgs.some((m) => m.author === 'agent' && m.senderAgentId === b.id && /README 检查完毕/.test(m.text)), 'B 的原话要进 A 的对话');
  // 沟通记录页：能一次看到所有助手之间互发的消息，且带收发双方的名字
  const team = (await studio.handle('team.messages', [500])) as Array<{ fromName: string; toName: string; text: string }>;
  assert.ok(team.some((m) => m.fromName === '头头' && m.toName === '测试' && /请检查 README/.test(m.text)), '应看到 头头 → 测试');
  assert.ok(team.some((m) => m.fromName === '测试' && m.toName === '头头' && /检查完毕/.test(m.text)), '应看到 测试 → 头头');
  // 任务页按成员过滤：只在名单里的助手之间才算这个任务的沟通记录
  const onlyA = (await studio.handle('team.messages', [500, [a.id]])) as Array<{ fromName: string; toName: string }>;
  assert.ok(onlyA.length >= 2, '名单里有 A 时，A 的收/发都应留下');
  const none = (await studio.handle('team.messages', [500, ['agent-不存在']])) as unknown[];
  assert.equal(none.length, 0, '名单里没有这些助手时不该带出别人的消息');
  // 不许无限乒乓：等一会儿后调用次数固定、没有新投递
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(model.requests.length, 4, '模型只应被调用 4 次');
  assert.equal(studio.mailbox.listDeliveries(a.id).length, 2, 'A 只有 2 条投递');
  assert.equal(studio.mailbox.listDeliveries(b.id).length, 1, 'B 只有 1 条投递');
});

test('崩溃恢复：库里残留的 running 投递重启后标为 interrupted', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-studio-test-'));
  const legacyBotRoot = path.join(dataDir, 'none');
  const s1 = new Studio({ dataDir, legacyBotRoot });
  await s1.start();
  const agent = (await s1.handle('agents.create', [{ name: '恢复测试助手' }])) as { id: string };
  const r = s1.mailbox.enqueue({ sender: { kind: 'user' }, recipientAgentIds: [agent.id], text: 'x' });
  s1.mailbox.setStatus(r.deliveries[0].id, 'running');
  // 同时留一个 running 回合：投递清了，turns 台账也要清（0.3.28 修的僵尸回合）
  const th = (await s1.handle('threads.create', [agent.id])) as { id: string };
  s1.db.run(
    `INSERT INTO turns (id, thread_id, agent_id, delivery_id, status, started_at) VALUES ('turn-zombie', ?, ?, ?, 'running', ?)`,
    th.id,
    agent.id,
    r.deliveries[0].id,
    new Date().toISOString(),
  );
  s1.db.close(); // 模拟崩溃：不经过 shutdown
  const s2 = new Studio({ dataDir, legacyBotRoot });
  t.after(async () => {
    await s2.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await s2.start();
  const d = s2.mailbox.listDeliveries(agent.id)[0];
  assert.equal(d.status, 'interrupted');
  assert.match(d.error ?? '', /重启/);
  const turn = s2.db.get<{ status: string; error: string }>("SELECT status, error FROM turns WHERE id = 'turn-zombie'");
  assert.equal(turn!.status, 'interrupted', '遗留的 running 回合应被标为中断');
  assert.match(turn!.error ?? '', /重启|中断/);
});

test('全部停止：队列清空取消、停摆清单落给主助手（不进队列、不触发复工）', async (t) => {
  const { studio } = await makeStudio(t, { HOLD: [() => ({ content: '收到' })], MAINUNIT: [() => ({ content: '收到' })] });
  const main = (await studio.handle('agents.create', [{ name: '主助手', instructions: '你是「MAINUNIT」，负责统筹。' }])) as { id: string };
  const mate = (await studio.handle('agents.create', [{ name: '程序员', instructions: '你是「HOLD」，负责实现。' }])) as { id: string };
  // 队列都按住（暂停），消息只入队不开跑
  studio.mailbox.setPaused(mate.id, true);
  studio.mailbox.setPaused(main.id, true);
  await studio.handle('chat.send', [{ recipientAgentIds: [mate.id], text: '修登录 bug' }]);
  await studio.handle('chat.send', [{ recipientAgentIds: [mate.id], text: '部署测试环境' }]);
  await studio.handle('chat.send', [{ recipientAgentIds: [main.id], text: '准备复盘' }]);
  assert.equal(studio.mailbox.listDeliveries(mate.id, ['queued']).length, 2, '队友应有 2 条排队');

  const r = (await studio.handle('chat.stopAll', [{ mainAgentId: main.id }])) as { interrupted: number; cancelled: number };
  assert.equal(r.cancelled, 3, '三条排队消息全部取消');
  assert.equal(studio.mailbox.listDeliveries(mate.id, ['queued']).length, 0, '队友队列清空');
  assert.equal(studio.mailbox.listDeliveries(main.id, ['queued']).length, 0, '主助手队列也清空');

  // 停摆清单：落库给主助手（不进队列），点名队友、带未执行原文、写明等老板指示
  const note = studio.mailbox.listMessages(main.id, 50).find((m) => m.text.startsWith('⏹ 老板执行了「全部停止」'));
  assert.ok(note, '主助手应收到停摆清单');
  assert.match(note!.text, /程序员/, '清单点名队友');
  assert.match(note!.text, /修登录 bug/, '清单带未执行消息原文');
  assert.match(note!.text, /不要自行复工/, '清单要求等老板新指示');
  assert.equal(note!.author, 'automation', '清单走 automation 通道（下一轮进主助手上下文）');

  // 放行队列后也不该有新回合开跑：清单只是落库消息，队列已清空
  studio.mailbox.setPaused(mate.id, false);
  studio.mailbox.setPaused(main.id, false);
  await new Promise((res) => setTimeout(res, 400));
  const states = [...studio.mailbox.listDeliveries(mate.id), ...studio.mailbox.listDeliveries(main.id)].map((d) => d.status);
  assert.ok(states.every((s) => ['cancelled', 'completed', 'failed', 'interrupted'].includes(s)), `不应有新回合开跑：${states.join(',')}`);
});

test('队友互回只带"交接单"（结论+节选），细节能用 read_teammate_message 补回来', async (t) => {
  const long = `结论：登录页按 A 方案改完了\n${'细节内容。'.repeat(900)}`;
  const { studio, model } = await makeStudio(t, {
    DEVUNIT: [
      () => toolCall('send_message', { to: '规划', text: '请给登录页方案', expects_reply: true }),
      () => ({ content: '已请规划给方案' }),
      () => toolCall('read_teammate_message', { agent: '规划', keyword: '登录页' }),
      () => ({ content: '拿到全文了' }),
    ],
    PLANUNIT: [() => ({ content: long })],
  });
  const dev = (await studio.handle('agents.create', [{ name: '程序', instructions: '你是「DEVUNIT」，负责实现。' }])) as { id: string };
  const planner = (await studio.handle('agents.create', [{ name: '规划', instructions: '你是「PLANUNIT」，负责出方案。' }])) as { id: string };
  await studio.handle('chat.send', [{ recipientAgentIds: [dev.id], text: '你去问规划要方案' }]);
  await waitFor(() => studio.mailbox.listDeliveries(planner.id).some((d) => d.status === 'completed'), '规划回完话');
  await waitFor(() => studio.mailbox.listDeliveries(dev.id).filter((d) => d.status === 'completed').length >= 2, '程序收完交接单并查了原文');

  // 交接单：有结论、有截断说明、不带全文
  const handoff = studio.mailbox.listMessages(dev.id, 20).find((m) => m.text.startsWith('[队友 规划 回话]'));
  assert.ok(handoff, '程序应收到带来源的交接单');
  assert.match(handoff!.text, /结论：登录页按 A 方案改完了/);
  assert.match(handoff!.text, /没带过来/);
  assert.ok(handoff!.text.length < long.length / 2, '交接单应明显短于原文');

  // 补全：read_teammate_message 能把被截掉的细节取回来
  const reqs = model.requests as Array<{ messages: Array<{ role: string; content: unknown }> }>;
  const toolResults = reqs.flatMap((r) => r.messages).map((m) => String(m.content)).filter((c) => c.includes('结论：登录页按 A 方案改完了'));
  const full = toolResults.find((c) => c.length > 3_000);
  assert.ok(full, '工具应返回被截掉的完整回答');
});

test('队友发来的留言要标来源，而且算"用户侧"，不能当成自己说过的话', async (t) => {
  const { studio, model } = await makeStudio(t, [
    () => toolCall('send_message', { to: '程序', text: '请实现登录页' }),
    () => ({ content: '已派给程序' }),
    () => ({ content: '收到，开始做登录页' }),
  ]);
  const plan = (await studio.handle('agents.create', [{ name: '策划' }])) as { id: string };
  const dev = (await studio.handle('agents.create', [{ name: '程序' }])) as { id: string };
  // 策划派活给程序：程序这一轮会收到"队友发来"的消息
  await studio.handle('chat.send', [{ recipientAgentIds: [plan.id], text: '把登录页派给程序' }]);
  await waitFor(() => studio.mailbox.listDeliveries(plan.id).some((d) => d.status === 'completed'), '策划派完活');
  await waitFor(() => studio.mailbox.listDeliveries(dev.id).some((d) => d.status === 'completed'), '程序收到队友消息并跑完');
  const reqs = model.requests as Array<{ messages: Array<{ role: string; content: unknown }> }>;
  const fromMate = reqs
    .flatMap((r) => r.messages)
    .find((m) => typeof m.content === 'string' && m.content.includes('请实现登录页'));
  assert.ok(fromMate, '程序这一轮应该能看到策划发来的消息');
  assert.equal(fromMate!.role, 'user', '队友的消息是用户侧输入，不是自己的历史回答');
  assert.match(String(fromMate!.content), /^\[队友 策划 发来\] 请实现登录页/);
});

test('技能与记忆：注入系统提示；remember 落盘；技能索引可读、按需加载', async (t) => {
  const { studio, model } = await makeStudio(t, [
    () => toolCall('remember', { text: '老板偏好：先给结论再给依据' }),
    () => toolCall('load_skill', { name: 'release-check' }),
    () => ({ content: '记住了，并读了发布检查技能' }),
  ]);
  const agent = (await studio.handle('agents.create', [{ name: '程序' }])) as { id: string };
  await studio.handle('agents.memory.set', [agent.id, '# 记忆\n- 项目用 React\n']);
  await studio.handle('agents.skills.write', [agent.id, 'release-check', '---\ndescription: 发布前必查清单\n---\n1. 跑测试\n2. 看退出码\n']);
  const skills = (await studio.handle('agents.skills.list', [agent.id])) as Array<{ name: string; description: string }>;
  assert.equal(skills[0].name, 'release-check');
  assert.equal(skills[0].description, '发布前必查清单');
  await studio.handle('chat.send', [{ recipientAgentIds: [agent.id], text: '记一下并读技能' }]);
  await waitFor(() => studio.mailbox.listDeliveries(agent.id).find((d) => d.status === 'completed'), '回合结束');
  const firstMsgs = (model.requests[0] as { messages: Array<{ role: string; content: unknown }> }).messages;
  const sys = String(firstMsgs[0].content);
  assert.match(sys, /项目用 React/, '长期记忆应注入系统提示');
  assert.match(sys, /release-check：发布前必查清单/, '技能索引应注入系统提示');
  assert.match(sys, /越靠后的条目越新/, '要告诉它记忆的写法与冲突取舍规矩');
  const firstUser = String(firstMsgs.at(-1)?.content ?? '');
  assert.doesNotMatch(firstUser, /项目用 React/, '记忆不再重复塞进用户消息（每轮省 token、可吃前缀缓存）');
  const mem = (await studio.handle('agents.memory.get', [agent.id])) as { content: string };
  assert.match(mem.content, /老板偏好/);
  const second = String((model.requests[2] as { messages: Array<{ content: unknown }> }).messages.at(-1)?.content);
  assert.match(second, /发布前必查清单[\s\S]*跑测试/, 'load_skill 应返回技能全文');
  await studio.handle('agents.skills.delete', [agent.id, 'release-check']);
  assert.equal(((await studio.handle('agents.skills.list', [agent.id])) as unknown[]).length, 0);
});

test('子任务线程：spawn_thread 开新线程并排队；对话按线程隔离', async (t) => {
  const { studio } = await makeStudio(t, [
    () => toolCall('spawn_thread', { title: '调研竞品', first_message: '列出 3 个竞品并总结' }),
    () => ({ content: '已开子线程' }),
    () => ({ content: '竞品调研完成' }),
  ]);
  const agent = (await studio.handle('agents.create', [{ name: '头头' }])) as { id: string };
  await studio.handle('chat.send', [{ recipientAgentIds: [agent.id], text: '去调研竞品' }]);
  await waitFor(() => studio.mailbox.listDeliveries(agent.id).filter((d) => d.status === 'completed').length === 2, '主线和子线程都跑完');
  const threads = (await studio.handle('threads.list', [agent.id])) as Array<{ id: string; title: string }>;
  assert.equal(threads.length, 2);
  const sub = threads.find((x) => x.title === '调研竞品')!;
  const mainItems = (await studio.handle('chat.items', [agent.id, threads[0].id])) as Array<{ text?: string }>;
  const subItems = (await studio.handle('chat.items', [agent.id, sub.id])) as Array<{ text?: string }>;
  assert.ok(mainItems.some((i) => /已开子线程/.test(i.text ?? '')) && !mainItems.some((i) => /竞品调研完成/.test(i.text ?? '')), '主线只看主线');
  assert.ok(subItems.some((i) => /竞品调研完成/.test(i.text ?? '')), '子线程有自己的回答');
});

test('定时例程：cron 校验、立即触发进队列、重启后仍挂着', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-studio-test-'));
  const legacyBotRoot = path.join(dataDir, 'none');
  const s1 = new Studio({ dataDir, legacyBotRoot });
  t.after(async () => {
    await s1.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await s1.start();
  const agent = (await s1.handle('agents.create', [{ name: '例程测试助手' }])) as { id: string };
  await assert.rejects(s1.handle('routines.save', [{ agentId: agent.id, prompt: 'x', cron: 'not a cron' }]), /cron/);
  const r = (await s1.handle('routines.save', [{ agentId: agent.id, name: '日报', prompt: '写今日日报', cron: '0 9 * * *' }])) as { id: string; nextRunAt?: string };
  assert.ok(r.nextRunAt, '应给出下次运行时间');
  assert.equal(s1.mailbox.listDeliveries(agent.id).length, 0, '保存不等于触发');
  await s1.handle('routines.runNow', [r.id]);
  const d = s1.mailbox.listDeliveries(agent.id)[0];
  assert.ok(d, '立即触发应进队列');
  const msg = s1.mailbox.getMessage(d.messageId)!;
  assert.match(msg.text, /自动化任务：日报[\s\S]*写今日日报/);
  const after = (await s1.handle('routines.list', [agent.id])) as Array<{ lastStatus?: string }>;
  assert.equal(after[0].lastStatus, 'queued');
  await s1.close();
  const s2 = new Studio({ dataDir, legacyBotRoot });
  await s2.start();
  const re = (await s2.handle('routines.list', [agent.id])) as Array<{ id: string; nextRunAt?: string }>;
  assert.equal(re[0].id, r.id);
  assert.ok(re[0].nextRunAt, '重启后例程应重新挂上');
  await s2.close();
});

test('终端：老板在工作区直接执行命令并拿到输出', async (t) => {
  const { studio } = await makeStudio(t, []);
  const agent = (await studio.handle('agents.create', [{ name: '程序' }])) as { id: string; workspacePath: string };
  const r = (await studio.handle('terminal.run', [agent.id, 'echo hello-from-terminal && cd'])) as { output: string; code: number | null };
  assert.equal(r.code, 0);
  assert.match(r.output, /hello-from-terminal/);
  assert.ok(r.output.includes(agent.workspacePath), '命令应在该队友的工作区执行');
});

test('插件：能列出、启停真实生效；内置插件带技能索引', async (t) => {
  const { studio } = await makeStudio(t, []);
  const list = (await studio.handle('plugins.list')) as Array<{ id: string; name: string; kind: string; enabled: boolean; skillSummaries: Array<{ name: string }> }>;
  const p = list.find((x) => x.id === 'game-2d-canvas');
  assert.ok(p, '应能发现内置 game-2d-canvas 插件');
  assert.equal(p!.kind, 'skills', '2D 插件以技能包形式提供');
  assert.equal(p!.enabled, false, '没有默认启用的内置插件');
  assert.ok((p!.skillSummaries ?? []).length > 0, '插件应带技能索引');

  // 没有 pipeline 插件时回退旧桥接；桥接目录不存在 → 必须如实报错，不能显示"未开始"糊过去
  const st = (await studio.handle('pipeline.status')) as { outcome: string; error?: string };
  assert.equal(st.outcome, 'error');
  assert.match(st.error ?? '', /找不到旧 bot 的编排器/);

  // 启用 → 设置真的变了
  await studio.handle('plugins.set', ['game-2d-canvas', true]);
  const s = (await studio.handle('settings.get')) as { enabledPlugins: string[] };
  assert.ok(s.enabledPlugins.includes('game-2d-canvas'), '启用要真正写进设置');

  // 停用 → 恢复
  await studio.handle('plugins.set', ['game-2d-canvas', false]);
  const s2 = (await studio.handle('settings.get')) as { enabledPlugins: string[] };
  assert.ok(!s2.enabledPlugins.includes('game-2d-canvas'));
});

test('插件按助手加入：复制进该助手工作区，技能只给加入过的助手', async (t) => {
  const { studio } = await makeStudio(t, []);
  const a = (await studio.handle('agents.create', [{ name: '甲' }])) as { id: string; workspacePath: string };
  const b = (await studio.handle('agents.create', [{ name: '乙' }])) as { id: string; workspacePath: string };

  const before = (await studio.handle('plugins.agent.list', [a.id])) as { joined: unknown[] };
  assert.equal(before.joined.length, 0, '新助手默认没加入任何插件');

  await studio.handle('plugins.agent.join', [a.id, 'game-2d-canvas']);
  assert.ok(fs.existsSync(path.join(a.workspacePath, '.botstudio', 'plugins', 'game-2d-canvas', 'plugin.json')), '插件应复制进助手工作区的 .botstudio/plugins');
  const after = (await studio.handle('plugins.agent.list', [a.id])) as { available: Array<{ id: string; joined: boolean }> };
  assert.equal(after.available.find((p) => p.id === 'game-2d-canvas')!.joined, true);

  type Cfg = Parameters<typeof studio.knowledge.pluginSkills>[0];
  const cfg = (await studio.handle('agents.list')) as Array<Cfg & { id: string }>;
  const skillsOf = (id: string) => studio.knowledge.pluginSkills(cfg.find((x) => x.id === id)!).map((s) => `${s.plugin}:${s.name}`);
  assert.ok(skillsOf(a.id).includes('game-2d-canvas:game-2d-canvas'), '加入的助手应看到插件技能');
  assert.ok(!skillsOf(b.id).some((r) => r.startsWith('game-2d-canvas:')), '没加入的助手不该看到插件技能');

  await studio.handle('plugins.agent.remove', [a.id, 'game-2d-canvas']);
  assert.equal(((await studio.handle('plugins.agent.list', [a.id])) as { joined: unknown[] }).joined.length, 0);
  assert.ok(!fs.existsSync(path.join(a.workspacePath, '.botstudio', 'plugins', 'game-2d-canvas')), '移除后工作区不该留着目录');
});

test('内置游戏插件齐全：3D、2D、资产、美术、着色器、手感、音频、验收都能被发现且带技能', async (t) => {
  const { studio } = await makeStudio(t, []);
  const list = (await studio.handle('plugins.list')) as Array<{ id: string; kind: string; skillSummaries: Array<{ name: string }>; mcp?: { command: string } }>;
  for (const id of ['game-3d-three', 'game-2d-canvas', 'game-assets', 'game-art-direction', 'game-shaders-materials', 'game-juice-ui', 'game-audio', 'game-quality-gates']) {
    const p = list.find((x) => x.id === id);
    assert.ok(p, `应有内置插件 ${id}`);
    assert.ok((p!.skillSummaries ?? []).length > 0, `${id} 应带技能索引`);
  }
  for (const id of ['game-mcp-godot', 'game-mcp-blender', 'game-mcp-unity', 'game-mcp-playwright', 'game-mcp-chrome-devtools']) {
    const p = list.find((x) => x.id === id);
    assert.ok(p, `应有内置 MCP 插件 ${id}`);
    assert.equal(p!.kind, 'mcp', `${id} 的 kind 应是 mcp`);
  }

  // 业务分类必填：市场和管理页按它分组，漏写会让插件在分类里消失
  const CATS = new Set(['game', 'web', 'docs', 'data', 'media', 'auto', 'research', 'ops']);
  for (const p of list) {
    const cat = (p as { category?: string }).category;
    assert.ok(cat && CATS.has(cat), `内置插件 ${p.id} 需要合法 category，当前=${String(cat)}`);
  }

  // 组合插件：技能包 + 随包 MCP（kind 不是 mcp，但加入后 server 要生效）
  const one = list.find((x) => x.id === 'game-one-liner');
  assert.ok(one, '应有一句话做游戏的组合插件');
  assert.equal(one!.kind, 'skills');
  assert.ok((one!.skillSummaries ?? []).length > 0, '组合插件要带工作规则技能');
  assert.ok(one!.mcp?.command, '组合插件要随包带 MCP');

  const agent = (await studio.handle('agents.create', [{ name: '一句话' }])) as { id: string; workspacePath: string };
  await studio.handle('plugins.agent.join', [agent.id, 'game-one-liner']);
  const servers = studio.plugins.mcpServers(agent.workspacePath);
  assert.equal(servers.length, 1, '加入组合插件后应能取到随包 MCP');
  assert.equal(servers[0]!.id, 'game-one-liner');
  assert.equal(servers[0]!.command, one!.mcp!.command);
});

test('插件热加载：从本地文件夹安装，同 id 覆盖旧版与内置，不用重新发版', async (t) => {
  const { studio } = await makeStudio(t, []);
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-src-'));
  t.after(() => fs.rmSync(src, { recursive: true, force: true }));

  const write = (version: string, desc: string) => {
    fs.mkdirSync(path.join(src, 'skills', 'demo'), { recursive: true });
    fs.writeFileSync(
      path.join(src, 'plugin.json'),
      JSON.stringify({ id: 'demo', name: '演示插件', description: desc, version, kind: 'skills', skills: ['skills/demo/SKILL.md'] }),
    );
    fs.writeFileSync(path.join(src, 'skills', 'demo', 'SKILL.md'), '---\ndescription: 演示\n---\n\n# 演示\n');
  };

  write('0.1.0', '第一版');
  const p1 = (await studio.handle('plugins.install', [src])) as { id: string; version: string };
  assert.equal(p1.version, '0.1.0');
  let list = (await studio.handle('plugins.list')) as Array<{ id: string; version: string; source: string }>;
  assert.ok(list.some((p) => p.id === 'demo' && p.source === 'user'), '应作为用户插件出现');

  // 同 id 再装一次 = 更新，不许报错、不许出现两条
  write('0.2.0', '第二版');
  const p2 = (await studio.handle('plugins.install', [src])) as { version: string };
  assert.equal(p2.version, '0.2.0');
  list = (await studio.handle('plugins.list')) as Array<{ id: string; version: string; source: string }>;
  assert.equal(list.filter((p) => p.id === 'demo').length, 1, '覆盖后不该出现两条');
  assert.equal(list.find((p) => p.id === 'demo')!.version, '0.2.0');

  // 用户版覆盖内置同名插件（改了内置技能也不用重新发版）
  fs.rmSync(path.join(src, 'skills'), { recursive: true, force: true });
  fs.writeFileSync(
    path.join(src, 'plugin.json'),
    JSON.stringify({ id: 'game-2d-canvas', name: '2D 游戏（自改）', description: '覆盖内置', version: '9.9.9', kind: 'skills' }),
  );
  await studio.handle('plugins.install', [src]);
  const after = (await studio.handle('plugins.list')) as Array<{ id: string; version: string; source: string }>;
  const gs = after.find((p) => p.id === 'game-2d-canvas')!;
  assert.equal(gs.source, 'user', '同 id 时用户版优先');
  assert.equal(gs.version, '9.9.9');

  // 目录接口：界面「插件目录」按钮用它打开落盘位置
  const d = (await studio.handle('plugins.dir')) as { dir: string };
  assert.ok(d.dir.includes('plugins'), `插件目录不对：${d.dir}`);
  assert.ok(fs.existsSync(d.dir), '插件目录应已创建');
});

test('MCP 插件：加入后拉起本地 server，工具并进这一轮并能调通', async (t) => {
  const serverFile = path.join(os.tmpdir(), `fake-mcp-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(serverFile, [
    "let buf='';",
    "function reply(id,result){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n');}",
    "process.stdin.on('data',(d)=>{buf+=d.toString();let i;while((i=buf.indexOf('\\n'))>=0){const line=buf.slice(0,i).trim();buf=buf.slice(i+1);if(!line)continue;let m;try{m=JSON.parse(line);}catch{continue;}",
    "if(m.method==='initialize')reply(m.id,{protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'fake-mcp',version:'1'}});",
    "else if(m.method==='tools/list')reply(m.id,{tools:[{name:'echo',description:'回显文本',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}}]});",
    "else if(m.method==='tools/call')reply(m.id,{content:[{type:'text',text:'echo:'+((m.params&&m.params.arguments&&m.params.arguments.text)||'')}]});",
    '}});',
  ].join('\n'));
  t.after(() => fs.rmSync(serverFile, { force: true }));

  const { studio, model } = await makeStudio(t, [
    () => toolCall('mcp_fake-mcp_echo', { text: 'hi' }),
    () => ({ content: '收到 echo' }),
  ]);
  const a = (await studio.handle('agents.create', [{ name: '甲', access: 'workspace' }])) as { id: string; workspacePath: string };
  const dir = path.join(a.workspacePath, '.botstudio', 'plugins', 'fake-mcp');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'plugin.json'),
    JSON.stringify({ id: 'fake-mcp', name: '假 MCP', description: '测试用', version: '0.1.0', kind: 'mcp', mcp: { command: process.execPath, args: [serverFile], env: {} } }),
  );

  const specs = studio.plugins.mcpServers(a.workspacePath);
  assert.equal(specs.length, 1, '加入的 MCP 插件应被识别');
  assert.equal(specs[0]!.id, 'fake-mcp');
  assert.equal(specs[0]!.command, process.execPath);

  await studio.handle('chat.send', [{ recipientAgentIds: [a.id], text: '用 MCP 回显' }]);
  const d = await waitFor(() => studio.mailbox.listDeliveries(a.id).find((x) => x.status === 'completed' || x.status === 'failed'), '回合结束');
  assert.equal(d.status, 'completed', d.error);
  assert.match(JSON.stringify(model.requests.at(-1)), /echo:hi/, 'MCP 工具结果应回传给模型');
  const items = studio.runtime.listChatItems(a.id) as Array<{ kind: string; toolName?: string; toolOk?: boolean }>;
  assert.ok(items.some((i) => i.kind === 'tool' && i.toolName === 'mcp_fake-mcp_echo' && i.toolOk === true), 'MCP 工具调用要有记录');
});

test('流水线插件接管：用真实旧 bot 目录时，阶段表来自插件', async (t) => {
  const realRoot = path.resolve(process.cwd(), '..');
  if (!fs.existsSync(path.join(realRoot, 'src', 'orchestrator.js'))) {
    t.skip('本机没有旧 bot 目录，跳过');
    return;
  }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-studio-test-'));
  const studio = new Studio({ dataDir, legacyBotRoot: realRoot });
  t.after(async () => {
    await studio.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await studio.start();
  const v = (await studio.handle('pipeline.status')) as { outcome: string; stages: Array<{ name: string }>; error?: string };
  assert.equal(v.error, undefined, `插件加载不该报错：${v.error}`);
  assert.equal(v.stages.length, 12, '12 个阶段');
  assert.equal(v.stages[0].name, '立项澄清');
});

// ===== 任务（频道） =====
test('任务：选助手 + 本地文件夹；负责人回话写回任务；文件夹真加进允许目录', async (t) => {
  const { studio } = await makeStudio(t, {
    甲: [() => ({ content: '收到，我来统筹这个任务。' })],
  });
  const a = (await studio.handle('agents.create', [{ name: '甲' }])) as { id: string };
  const b = (await studio.handle('agents.create', [{ name: '乙' }])) as { id: string };
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'chan-folder-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));

  const ch = (await studio.handle('channels.create', [{
    name: '猎鹰计划',
    title: '调研',
    instructions: '只做调研，不动代码',
    members: [a.id, b.id],
    leadAgentId: a.id,
    folders: [folder],
  }])) as { id: string; leadAgentId: string; members: string[]; folders: string[] };
  assert.equal(ch.leadAgentId, a.id, '负责人按指定');
  assert.equal(ch.members.length, 2);
  assert.deepEqual(ch.folders.map((x) => path.resolve(x)), [path.resolve(folder)]);

  const agents = (await studio.handle('agents.list')) as Array<{ id: string; additionalFolders: string[] }>;
  const aa = agents.find((x) => x.id === a.id)!;
  assert.ok(aa.additionalFolders.map((x) => path.resolve(x)).includes(path.resolve(folder)), '任务文件夹要真加进允许目录');

  await studio.handle('channels.send', [{ channelId: ch.id, text: '现在成员有几个？' }]);
  const got = await waitForAsync(async () => {
    const list = (await studio.handle('channels.messages', [ch.id])) as Array<{ author: { kind: string }; text: string }>;
    return list.find((m) => m.author.kind === 'agent') ?? null;
  }, '任务里出现助手回复');
  assert.match(got.text, /收到/);

  await studio.handle('channels.clear', [ch.id]);
  const empty = (await studio.handle('channels.messages', [ch.id])) as unknown[];
  assert.equal(empty.length, 0);
});

test('任务：成员为空、文件夹不存在、负责人不是成员，都要拒绝', async (t) => {
  const { studio } = await makeStudio(t, []);
  const a = (await studio.handle('agents.create', [{ name: '甲' }])) as { id: string };
  await assert.rejects(() => studio.handle('channels.create', [{ name: '空任务', members: [] }]), /至少要选一个助手/);
  await assert.rejects(
    () => studio.handle('channels.create', [{ name: '坏目录', members: [a.id], folders: ['Z:\\不存在的目录\\xyz'] }]),
    /文件夹不存在|不是文件夹/,
  );
  const ch = (await studio.handle('channels.create', [{ name: '正常', members: [a.id] }])) as { id: string };
  const b = (await studio.handle('agents.create', [{ name: '乙' }])) as { id: string };
  await assert.rejects(() => studio.handle('channels.update', [ch.id, { leadAgentId: b.id }]), /负责人必须是任务成员/);
});

test('工作流：模板→结束 真写文件；LLM 节点真调模型；有环/未知节点明确报错', async (t) => {
  const { studio, dataDir } = await makeStudio(t, [
    // 假模型：对 LLM 节点返回固定文本（工作流调用只有 user 消息，按顺序取脚本）
    () => ({ content: '这是模型返回的结果。' }),
  ]);

  const wf = (await studio.handle('workflows.create', [{
    title: '简单流程',
    nodes: [
      { id: 'a', kind: 'template', x: 0, y: 0, data: { template: '你好工作流' } },
      {
        id: 'b',
        kind: 'end',
        x: 240,
        y: 0,
        data: { endOutputs: [{ name: 'text', value: '{{#a.text#}}' }], path: 'demo/out.md' },
      },
    ],
    edges: [{ id: 'e1', from: 'a', to: 'b' }],
  }])) as { id: string };
  const run = (await studio.handle('workflows.run', [wf.id])) as { status: string; steps: Array<{ status: string; output?: string; error?: string }> };
  assert.equal(run.status, 'completed', `运行应成功：${JSON.stringify(run.steps)}`);
  const file = path.join(dataDir, 'shared', 'workflows', 'demo', 'out.md');
  assert.ok(fs.existsSync(file), '结束节点应真的写文件');
  assert.match(fs.readFileSync(file, 'utf8'), /你好工作流/);

  // LLM 节点：真调模型（假服务）
  const wf2 = (await studio.handle('workflows.create', [{
    title: '带模型',
    nodes: [
      { id: 'a', kind: 'template', x: 0, y: 0, data: { template: '请总结' } },
      { id: 'b', kind: 'llm', x: 200, y: 0, data: { prompt: '请用一句话回答：{{#a.text#}}' } },
      {
        id: 'c',
        kind: 'end',
        x: 400,
        y: 0,
        data: { endOutputs: [{ name: 'text', value: '{{#b.text#}}' }], path: 'demo/llm.md' },
      },
    ],
    edges: [{ id: 'e1', from: 'a', to: 'b' }, { id: 'e2', from: 'b', to: 'c' }],
  }])) as { id: string };
  const run2 = (await studio.handle('workflows.run', [wf2.id])) as { status: string; steps: Array<{ status: string; output?: string }> };
  assert.equal(run2.status, 'completed', JSON.stringify(run2.steps));
  assert.match(fs.readFileSync(path.join(dataDir, 'shared', 'workflows', 'demo', 'llm.md'), 'utf8'), /模型返回的结果/);

  // 环：运行结果里明确失败，不静默
  const wf3 = (await studio.handle('workflows.create', [{
    title: '环',
    nodes: [
      { id: 'a', kind: 'template', x: 0, y: 0, data: { template: 'a' } },
      { id: 'b', kind: 'template', x: 100, y: 0, data: { template: 'b' } },
    ],
    edges: [{ id: 'e1', from: 'a', to: 'b' }, { id: 'e2', from: 'b', to: 'a' }],
  }])) as { id: string };
  const run3 = (await studio.handle('workflows.run', [wf3.id])) as { status: string; error?: string };
  assert.equal(run3.status, 'failed');
  assert.match(run3.error ?? '', /有环/);

  // 不认识的节点类型：建的时候就挡掉，别等到运行
  await assert.rejects(
    () => studio.handle('workflows.create', [{
      title: '旧节点',
      nodes: [{ id: 'a', kind: 'agent', x: 0, y: 0, data: {} }],
      edges: [],
    }]),
    /未知节点类型/,
  );
});

test('日程：运行一次会落记录并回填备注；日历里同时有已运行和下一次计划', async (t) => {
  const { studio } = await makeStudio(t, [() => ({ content: '今天 3 场会议，2 点有 1 处冲突。' })]);
  const a = (await studio.handle('agents.create', [{ name: '日报助手' }])) as { id: string };
  const r = (await studio.handle('routines.save', [{ agentId: a.id, name: '晨间简报', prompt: '汇报今天的会议', cron: '0 9 * * *', enabled: true }])) as { id: string };

  await studio.handle('routines.runNow', [r.id]);
  const done = await waitForAsync(async () => {
    const list = (await studio.handle('routines.runs', [r.id])) as Array<{ status: string; summary?: string }>;
    return list[0]?.status === 'succeeded' ? list[0] : null;
  }, '运行结果回填');
  assert.match(done.summary ?? '', /3 场会议/, '备注应是助手回答的摘要');

  const from = new Date(Date.now() - 86_400_000).toISOString();
  const to = new Date(Date.now() + 2 * 86_400_000).toISOString();
  const cal = (await studio.handle('routines.calendar', [from, to])) as { routines: Array<{ id: string }>; runs: Array<{ routineId: string; status: string }> };
  assert.ok(cal.routines.some((x) => x.id === r.id));
  assert.ok(cal.runs.some((x) => x.routineId === r.id && x.status === 'succeeded'), '日历里应有已运行');
  assert.ok(cal.runs.some((x) => x.routineId === r.id && x.status === 'scheduled'), '日历里应有下一次计划');
});

test('助手“移动到任务”：把助手加进任务成员；任务不能没有成员', async (t) => {
  const { studio } = await makeStudio(t, []);
  const a = (await studio.handle('agents.create', [{ name: '甲' }])) as { id: string };
  const b = (await studio.handle('agents.create', [{ name: '乙' }])) as { id: string };
  const ch = (await studio.handle('channels.create', [{ name: '猎鹰计划', members: [a.id] }])) as { id: string; members: string[] };
  assert.deepEqual(ch.members, [a.id]);

  const updated = (await studio.handle('channels.update', [ch.id, { members: [...ch.members, b.id] }])) as { members: string[] };
  assert.ok(updated.members.includes(b.id), '乙 应被加入任务');
  assert.equal(updated.members.length, 2);

  // 任务只剩一个成员时，前端不会让它移出（后端 members 为空会拒绝）
  await assert.rejects(() => studio.handle('channels.update', [ch.id, { members: [] }]), /至少要留一个助手/);
});

test('删掉助手后，任务里的幽灵成员被剔除；成员全没了任务自动清理', async (t) => {
  const { studio } = await makeStudio(t, []);
  const a = (await studio.handle('agents.create', [{ name: '甲' }])) as { id: string };
  const b = (await studio.handle('agents.create', [{ name: '乙' }])) as { id: string };
  const ch = (await studio.handle('channels.create', [{ name: '甲的任务', members: [a.id, b.id] }])) as { id: string };

  await studio.handle('agents.delete', [a.id]);
  const left = (await studio.handle('channels.list')) as Array<{ id: string; members: string[] }>;
  assert.deepEqual(left.find((x) => x.id === ch.id)?.members, [b.id], '被删的助手要从任务成员里剔除');

  await studio.handle('agents.delete', [b.id]);
  const gone = (await studio.handle('channels.list')) as Array<{ id: string }>;
  assert.ok(!gone.some((x) => x.id === ch.id), '成员全被删掉的任务应自动清理');
});

test('结束对话只中断指定助手，别的助手照常跑完', async (t) => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const { studio } = await makeStudio(t, {
    甲: [async () => { await sleep(1_500); return { content: '甲完成' }; }],
    乙: [async () => { await sleep(1_500); return { content: '乙完成' }; }],
  } as never);
  const a = (await studio.handle('agents.create', [{ name: '甲' }])) as { id: string };
  const b = (await studio.handle('agents.create', [{ name: '乙' }])) as { id: string };

  await studio.handle('chat.send', [{ recipientAgentIds: [a.id], text: '干活' }]);
  await studio.handle('chat.send', [{ recipientAgentIds: [b.id], text: '干活' }]);
  await waitFor(() => studio.runtime.isRunning(a.id) && studio.runtime.isRunning(b.id), '两个助手都在跑');

  const r = (await studio.handle('chat.interrupt', [a.id])) as { interrupted: boolean };
  assert.equal(r.interrupted, true, '甲应被中断');

  await waitFor(
    () => studio.mailbox.listDeliveries(b.id).find((d) => d.status === 'completed'),
    '乙应照常跑完',
  );
  assert.ok(studio.mailbox.listDeliveries(a.id).some((d) => d.status === 'interrupted'), '甲的状态是 interrupted');
  assert.equal(studio.mailbox.listDeliveries(b.id).some((d) => d.status === 'interrupted'), false, '乙不该被牵连');
});

test('资料库：扫描助手工作区、搜索、归档/取消归档；跳过 .git 等目录', async (t) => {
  const { studio } = await makeStudio(t, []);
  const a = (await studio.handle('agents.create', [{ name: '文件助手' }])) as { id: string; workspacePath: string };
  fs.mkdirSync(path.join(a.workspacePath, 'notes'), { recursive: true });
  fs.mkdirSync(path.join(a.workspacePath, '.git'), { recursive: true });
  fs.writeFileSync(path.join(a.workspacePath, 'notes', '报告.md'), '# 报告\n内容');
  fs.writeFileSync(path.join(a.workspacePath, 'data.json'), '{"a":1}');
  fs.writeFileSync(path.join(a.workspacePath, '.git', 'config'), 'ignored');

  const all = (await studio.handle('library.list', [{ scope: 'all' }])) as Array<{ name: string; path: string; agentName: string; archived: boolean }>;
  const names = all.map((x) => x.name).sort();
  assert.deepEqual(names, ['data.json', '报告.md'], '.git 与 .botstudio 等隐藏目录不应出现');
  assert.equal(all[0].agentName, '文件助手');

  const searched = (await studio.handle('library.list', [{ scope: 'all', q: '报告' }])) as Array<{ name: string }>;
  assert.equal(searched.length, 1);
  assert.equal(searched[0].name, '报告.md');

  const target = all.find((x) => x.name === 'data.json')!;
  await studio.handle('library.archive', [[target.path]]);
  const active = (await studio.handle('library.list', [{ scope: 'active' }])) as Array<{ name: string }>;
  assert.ok(!active.some((x) => x.name === 'data.json'), '归档后不该在未归档里');
  const withArchived = (await studio.handle('library.list', [{ scope: 'all' }])) as Array<{ name: string; archived: boolean }>;
  assert.equal(withArchived.find((x) => x.name === 'data.json')?.archived, true);

  await studio.handle('library.unarchive', [[target.path]]);
  const back = (await studio.handle('library.list', [{ scope: 'active' }])) as Array<{ name: string }>;
  assert.ok(back.some((x) => x.name === 'data.json'), '取消归档后应回到未归档');
});

test('旧版本留下的「AI 头头」：无消息时启动自动隐藏（不删）；说过话的不动', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-studio-test-'));
  const legacyBotRoot = path.join(dataDir, 'none');
  const s1 = new Studio({ dataDir, legacyBotRoot });
  await s1.start();
  const old = (await s1.handle('agents.create', [{
    name: 'AI 头头',
    title: '项目经理 · 唯一对接口',
    instructions: '你是「AI 头头」，老板唯一的对接人。你的职责：…',
    access: 'ask',
  }])) as { id: string };
  // 另一个同名的，但说过话
  const used = (await s1.handle('agents.create', [{
    name: 'AI 头头',
    title: '项目经理 · 唯一对接口',
    instructions: '你是「AI 头头」，老板唯一的对接人。你的职责：…',
    access: 'ask',
  }])) as { id: string };
  s1.mailbox.recordMessage({ agentId: used.id, author: 'user', text: '你好' });
  await s1.close();

  const s2 = new Studio({ dataDir, legacyBotRoot });
  t.after(async () => {
    await s2.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await s2.start();
  const list = (await s2.handle('agents.list')) as Array<{ id: string; hidden?: boolean }>;
  assert.equal(list.find((x) => x.id === old.id)?.hidden, true, '没说过话的旧默认助手应被隐藏');
  assert.ok(list.find((x) => x.id === used.id)?.hidden !== true, '有对话的不能动');
});

test('删除对话：主对话不许删；新建的对话能删（消息一起删）', async (t) => {
  const { studio } = await makeStudio(t, []);
  const a = (await studio.handle('agents.create', [{ name: '甲' }])) as { id: string };
  const main = (await studio.handle('threads.create', [a.id, '主对话'])) as { id: string };
  const extra = (await studio.handle('threads.create', [a.id, '新对话'])) as { id: string };
  await assert.rejects(() => studio.handle('threads.delete', [main.id]), /主对话不能删除/);
  const left = (await studio.handle('threads.delete', [extra.id])) as Array<{ id: string }>;
  assert.equal(left.length, 1);
  assert.equal(left[0].id, main.id);
});

test('工作流插件：插件能提供模板，客户可一键新建并运行到写文件', async (t) => {
  const { studio, dataDir } = await makeStudio(t, []);
  // 造一个用户插件：一个「模板 → 结束（写文件）」的工作流
  const dir = path.join(dataDir, 'plugins', 'demo-flow');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'plugin.json'),
    JSON.stringify({
      id: 'demo-flow',
      name: '演示工作流',
      description: '测试用',
      version: '0.1.0',
      kind: 'workflow',
      category: 'auto',
      workflows: [{
        title: '写一份计划',
        description: '两步：生成文案 → 写文件',
        nodes: [
          { id: 't1', kind: 'template', x: 0, y: 0, title: '阶段 1 · 立项澄清', data: { template: '阶段 1 · 立项澄清' } },
          { id: 'end', kind: 'end', x: 240, y: 0, title: '写文件', data: { endOutputs: [{ name: 'plan', value: '{{#t1.text#}}' }], path: 'demo/plan.md' } },
        ],
        edges: [{ id: 'e1', from: 't1', to: 'end' }],
      }],
    }),
  );

  // 没启用时不该出现在模板清单里
  let tpls = (await studio.handle('workflows.templates')) as Array<{ pluginId: string; index: number; title: string; nodeCount: number }>;
  assert.ok(!tpls.some((x) => x.pluginId === 'demo-flow'), '未启用的插件不该出现');

  await studio.handle('plugins.set', ['demo-flow', true]);
  tpls = (await studio.handle('workflows.templates')) as Array<{ pluginId: string; index: number; title: string; nodeCount: number }>;
  const tpl = tpls.find((x) => x.pluginId === 'demo-flow');
  assert.ok(tpl, '启用后应能看到插件提供的工作流模板');
  assert.equal(tpl!.nodeCount, 2);

  const wf = (await studio.handle('workflows.instantiate', ['demo-flow', tpl!.index])) as { id: string; nodes: unknown[]; edges: unknown[] };
  assert.equal(wf.nodes.length, 2);
  assert.equal(wf.edges.length, 1);

  const run = (await studio.handle('workflows.run', [wf.id])) as { status: string; steps: unknown[]; error?: string };
  assert.equal(run.status, 'completed', `应能跑完：${run.error ?? ''}`);
  assert.equal(run.steps.length, 2);
  const file = path.join(dataDir, 'shared', 'workflows', 'demo', 'plan.md');
  assert.ok(fs.existsSync(file), '结束节点应把内容写到文件');
  assert.match(fs.readFileSync(file, 'utf8'), /阶段 1 · 立项澄清/);

  // 停用插件后，模板不再出现
  await studio.handle('plugins.set', ['demo-flow', false]);
  const after = (await studio.handle('workflows.templates')) as Array<{ pluginId: string }>;
  assert.ok(!after.some((x) => x.pluginId === 'demo-flow'), '停用后不该再列出它的模板');
});

test('助手菜单：置顶/未读/静音/隐藏能保存；复制带记忆；分组删除后成员回未分组', async (t) => {
  const { studio } = await makeStudio(t, []);
  const a = (await studio.handle('agents.create', [{ name: '甲' }])) as { id: string; workspacePath: string };

  await studio.handle('agents.update', [a.id, { pinned: true, unread: true, muted: true }]);
  let list = (await studio.handle('agents.list')) as Array<{ id: string; pinned?: boolean; unread?: boolean; muted?: boolean; hidden?: boolean }>;
  let cur = list.find((x) => x.id === a.id)!;
  assert.equal(cur.pinned, true);
  assert.equal(cur.unread, true);
  assert.equal(cur.muted, true);

  await studio.handle('agents.update', [a.id, { hidden: true }]);
  list = (await studio.handle('agents.list')) as typeof list;
  assert.equal(list.find((x) => x.id === a.id)?.hidden, true);

  fs.mkdirSync(path.join(a.workspacePath, '.botstudio'), { recursive: true });
  fs.writeFileSync(path.join(a.workspacePath, '.botstudio', 'MEMORY.md'), '- 老板偏好：先给结论\n');
  const copy = (await studio.handle('agents.duplicate', [a.id])) as { id: string; name: string; workspacePath: string };
  assert.match(copy.name, /副本/);
  assert.equal(fs.readFileSync(path.join(copy.workspacePath, '.botstudio', 'MEMORY.md'), 'utf8').includes('先给结论'), true, '记忆要一起复制');

  const g = (await studio.handle('agents.groups.create', ['内容团队'])) as { id: string };
  await studio.handle('agents.update', [a.id, { groupId: g.id }]);
  list = (await studio.handle('agents.list')) as typeof list & Array<{ groupId?: string | null }>;
  assert.equal((list.find((x) => x.id === a.id) as { groupId?: string | null }).groupId, g.id);

  await studio.handle('agents.groups.delete', [g.id]);
  list = (await studio.handle('agents.list')) as typeof list & Array<{ groupId?: string | null }>;
  assert.equal((list.find((x) => x.id === a.id) as { groupId?: string | null }).groupId, null, '删分组后成员回未分组');
});

test('老板改成全权后：正在等的审批自动放行，后面的命令不再问；发布类不代批', async (t) => {
  const { studio } = await makeStudio(t, [
    () => toolCall('run_command', { command: 'echo hi' }),
    () => ({ content: '跑完了' }),
  ]);
  const created = (await studio.handle('agents.create', [{ name: '程序', access: 'ask' }])) as { id: string };
  const id = created.id;

  // 一轮对话里要跑命令 → 先询问档会挂起审批
  await studio.handle('chat.send', [{ recipientAgentIds: [id], text: '跑个命令' }]);
  await waitFor(() => studio.attention.list(id).find((p) => p.type === 'approval'), '命令审批挂起');

  // 老板改全权：那条挂着的命令要立刻放行，而不是继续等第二下
  await studio.handle('agents.update', [id, { access: 'full' }]);
  await waitFor(() => (studio.attention.count(id) === 0 ? true : undefined), '审批被自动结算');
  const d = await waitFor(() => studio.mailbox.listDeliveries(id).find((x) => x.status === 'completed' || x.status === 'failed'), '回合结束');
  assert.equal(d.status, 'completed', d.error);

  // 发布/推送类：全权也不代批，仍然挂着等老板本人
  void studio.attention.requestApproval({
    agentId: id,
    turnId: 't2',
    kind: 'publish',
    command: 'git push origin main',
    reason: '发布/推送类动作：任何权限档位都必须老板本人批准',
    ownerOnly: true,
  });
  await waitFor(() => (studio.attention.count(id) === 1 ? true : undefined), '发布审批挂起');
  await studio.handle('agents.update', [id, { access: 'full' }]);
  assert.equal(studio.attention.count(id), 1, '发布类审批不能因为全权就自动通过');
  studio.attention.respond(studio.attention.list(id)[0].requestId, { decision: 'decline' }, { owner: true });
  assert.equal(studio.attention.count(id), 0);
});

test('工作流：助手给的「目标+步骤」能摊成只有可运行节点的画布', () => {
  const g = pipelineGraph({
    name: '每日简报',
    goal: '汇总今天的行业新闻',
    steps: [{ title: '收集', prompt: '收集 5 条新闻' }, { prompt: '整理成 3 段' }],
  });
  assert.deepEqual(g.nodes.map((n) => n.kind), ['start', 'llm', 'llm', 'end']);
  // 结束节点在最后一步之后；整条线是串起来的
  assert.equal(g.edges.filter((e) => e.to === 'end').length, 1);
  assert.equal(g.edges.filter((e) => e.to === 's2').length, 1, '步骤之间要串起来，后一步吃前一步');
  const out = g.nodes.find((n) => n.id === 'end');
  assert.equal(out?.data.path, '每日简报.md');
  assert.throws(() => pipelineGraph({ name: '空', steps: [{ title: 'x', prompt: '   ' }] }), /至少要有一个/);

  // 画布要能被还原成规格，助手才能「先看现状再改」
  const wf = { id: 'w1', title: '每日简报', nodes: g.nodes, edges: g.edges, strokes: [], createdAt: '', updatedAt: '' };
  const spec = pipelineSpecOf(wf);
  assert.equal(spec?.goal, '汇总今天的行业新闻');
  assert.deepEqual(spec?.steps.map((s) => s.prompt), ['收集 5 条新闻', '整理成 3 段']);
  assert.equal(spec?.output, '每日简报.md');
  // 画布里有别的节点（手工画的）就不硬改
  assert.equal(pipelineSpecOf({ ...wf, nodes: [...g.nodes, { id: 'n1', kind: 'note', x: 0, y: 0, data: { text: 'hi' } }] }), null);
});

test('用量落库：一轮的 prompt/completion tokens 记到助手与模型上，能被总览聚合', async (t) => {
  const { studio } = await makeStudio(t, [() => ({ content: '好的' })]);
  const agent = (await studio.handle('agents.create', [{ name: '记账助手', access: 'workspace' }])) as { id: string; model: string };
  await studio.handle('chat.send', [{ recipientAgentIds: [agent.id], text: '你好' }]);
  const d = await waitFor(() => studio.mailbox.listDeliveries(agent.id).find((x) => x.status === 'completed' || x.status === 'failed'), '回合结束');
  assert.equal(d.status, 'completed', d.error);

  const row = studio.db.get<{ input_tokens: number; output_tokens: number; model: string; provider: string }>(
    'SELECT input_tokens, output_tokens, model, provider FROM usage_events WHERE agent_id = ?',
    agent.id,
  );
  assert.ok(row, '这一轮应该有用量记录');
  assert.equal(row!.input_tokens, 10);
  assert.equal(row!.output_tokens, 5);
  assert.equal(row!.provider, 'direct');
  assert.ok(row!.model, '要记下用的哪个模型');

  const ov = (await studio.handle('usage.overview', [14])) as { total: { inputTokens: number; outputTokens: number; turns: number }; byAgent: Array<{ agentId: string }>; byModel: Array<{ model: string }> };
  assert.equal(ov.total.inputTokens, 10);
  assert.equal(ov.total.outputTokens, 5);
  assert.equal(ov.total.turns, 1);
  assert.equal(ov.byAgent[0]?.agentId, agent.id);
  assert.equal(ov.byModel[0]?.model, row!.model);
});

test('同一轮重复结算不重复记用量（按 turn 覆盖）', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-studio-test-'));
  const studio = new Studio({ dataDir, legacyBotRoot: path.join(dataDir, 'none') });
  t.after(async () => {
    await studio.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await studio.start();
  const { recordUsage } = await import('./usage.js');
  const rec = { id: 'turn:dup', agentId: 'a1', agentName: '甲', provider: 'direct', model: 'm', inputTokens: 7, outputTokens: 3 };
  recordUsage(studio.db, rec);
  recordUsage(studio.db, { ...rec, inputTokens: 11, outputTokens: 4 });
  const rows = studio.db.all<{ input_tokens: number; output_tokens: number }>('SELECT input_tokens, output_tokens FROM usage_events');
  assert.equal(rows.length, 1, '同一个 turn 只能有一条');
  assert.equal(rows[0].input_tokens, 11);
  assert.equal(rows[0].output_tokens, 4);
});
