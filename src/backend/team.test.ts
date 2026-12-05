// 组队能力：建任务、加人、列任务。主 agent 靠这三个方法把团队拉起来。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Studio } from './studio.js';

async function make(t: { after: (fn: () => Promise<void> | void) => void }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-team-'));
  const studio = new Studio({ dataDir, legacyBotRoot: path.join(dataDir, 'none') });
  t.after(async () => {
    await studio.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await studio.start();
  return studio;
}

test('建任务：自己默认是负责人，成员按名字解析', async (t) => {
  const s = await make(t);
  const lead = (await s.handle('agents.create', [{ name: '主脑' }])) as { id: string };
  await s.handle('agents.create', [{ name: '策划' }]);
  await s.handle('agents.create', [{ name: '程序' }]);

  const c = s.createTaskForAgent({ name: '塔防', purpose: '做一个塔防', members: ['策划', '程序'], creatorId: lead.id });
  assert.equal(c.name, '塔防');
  assert.equal(c.members.length, 3, '自己 + 策划 + 程序');

  const list = s.listTasksForAgents();
  assert.equal(list.length, 1);
  assert.equal(list[0].lead, '主脑', '创建者默认当负责人');
  assert.deepEqual([...list[0].members].sort(), ['主脑', '策划', '程序'].sort());
});

test('重复加同一个人不会重复进列表', async (t) => {
  const s = await make(t);
  const lead = (await s.handle('agents.create', [{ name: '主脑' }])) as { id: string };
  const a = (await s.handle('agents.create', [{ name: '策划' }])) as { id: string };
  s.createTaskForAgent({ name: '项目', members: [], creatorId: lead.id });
  s.addAgentToTask({ task: '项目', agent: a.id });
  const again = s.addAgentToTask({ task: '项目', agent: '策划' });
  assert.equal(again.members.length, 2);
});

test('加不存在的人要报错，不能静默吞掉', async (t) => {
  const s = await make(t);
  const lead = (await s.handle('agents.create', [{ name: '主脑' }])) as { id: string };
  s.createTaskForAgent({ name: '项目', members: [], creatorId: lead.id });
  assert.throws(() => s.addAgentToTask({ task: '项目', agent: '查无此人' }), /没有这个助手/);
  assert.throws(() => s.addAgentToTask({ task: '不存在的任务', agent: '主脑' }), /没有这个任务/);
});
test('建助手时把专属技能落到它自己的工作区', async (t) => {
  const s = await make(t);
  const made = s.createAgentForParent({
    name: '策划',
    duty: '把模糊想法拆成可验收的玩法条目',
    skills: [{ name: '需求拆解', content: '# 需求拆解\n1. 先写验收标准\n2. 再写玩法' }],
  });
  const agent = s.agents.get(made.id);
  assert.ok(agent, '助手应已入库');
  const file = path.join(agent!.workspacePath, '.botstudio', 'skills', '需求拆解', 'SKILL.md');
  assert.ok(fs.existsSync(file), '技能文件应写到它自己的工作区');
  assert.match(fs.readFileSync(file, 'utf8'), /验收标准/);
  assert.match(agent!.instructions ?? '', /不猜/, '规则要写进 instructions');
});

test('创建助手尊重所选工作空间；子助手落在父助手工作区下', async (t) => {
  const s = await make(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-ws-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const parentWs = path.join(root, 'my-project');

  const parent = (await s.handle('agents.create', [{ name: '老板的助手', workspacePath: parentWs }])) as { id: string; workspacePath: string };
  assert.equal(path.resolve(parent.workspacePath), path.resolve(parentWs), '必须在老板选的目录里干活，不能落到数据目录');
  assert.ok(fs.existsSync(parentWs), '工作空间要真的建出来');

  const made = s.createAgentForParent({ name: '程序', duty: '写代码', parentId: parent.id });
  const child = s.agents.get(made.id)!;
  assert.ok(
    path.resolve(child.workspacePath).startsWith(path.resolve(parentWs) + path.sep),
    '子助手必须继承父助手的工作空间（落在其子目录），不能跑回数据目录',
  );
});

test('助手自己的文件就在工作区里；换工作区会把记忆/技能带过去', async (t) => {
  const s = await make(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-ws2-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const ws1 = path.join(root, 'a');
  const a = (await s.handle('agents.create', [{ name: '在自己工作区干活', workspacePath: ws1 }])) as { id: string; workspacePath: string };
  assert.ok(fs.existsSync(path.join(ws1, '.botstudio', 'MEMORY.md')), '工作区里应立刻有 .botstudio/MEMORY.md');
  assert.ok(fs.existsSync(path.join(ws1, '.botstudio', 'skills')), '工作区里应有 .botstudio/skills/');
  assert.ok(fs.existsSync(path.join(ws1, '.botstudio', 'plugins')), '工作区里应有 .botstudio/plugins/');
  assert.ok(!fs.existsSync(path.join(ws1, 'MEMORY.md')), '根目录保持干净，不放助手自己的文件');
  fs.mkdirSync(path.join(ws1, '.botstudio', 'skills', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(ws1, '.botstudio', 'skills', 'demo', 'SKILL.md'), '# demo\n', 'utf8');

  const ws2 = path.join(root, 'b');
  const changed = (await s.handle('agents.workspace.change', [a.id, ws2])) as { workspacePath: string };
  assert.equal(path.resolve(changed.workspacePath), path.resolve(ws2), '工作区应切到新目录');
  assert.ok(fs.existsSync(path.join(ws2, '.botstudio', 'MEMORY.md')), '记忆要复制到新工作区');
  assert.ok(fs.existsSync(path.join(ws2, '.botstudio', 'skills', 'demo', 'SKILL.md')), '技能要复制到新工作区');
  assert.ok(fs.existsSync(path.join(ws1, '.botstudio', 'MEMORY.md')), '旧目录保留，不删');
});

test('老工作区根目录的记忆/技能会收进 .botstudio，项目目录保持干净', async (t) => {
  const s = await make(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-ws3-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ws = path.join(root, 'proj');
  fs.mkdirSync(path.join(ws, 'skills', '旧技能'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'MEMORY.md'), '- 旧记忆\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'skills', '旧技能', 'SKILL.md'), '# 旧技能\n', 'utf8');

  await s.handle('agents.create', [{ name: '老助手', workspacePath: ws }]);
  assert.ok(fs.existsSync(path.join(ws, '.botstudio', 'MEMORY.md')), '记忆应搬进 .botstudio');
  assert.match(fs.readFileSync(path.join(ws, '.botstudio', 'MEMORY.md'), 'utf8'), /旧记忆/);
  assert.ok(fs.existsSync(path.join(ws, '.botstudio', 'skills', '旧技能', 'SKILL.md')), '技能应搬进 .botstudio');
  assert.ok(!fs.existsSync(path.join(ws, 'MEMORY.md')), '根目录不再留记忆文件');
  assert.ok(!fs.existsSync(path.join(ws, 'skills')), '根目录不再留 skills 目录');
});

test('紧急消息可插到队首，普通消息仍按先来后到', async (t) => {
  const s = await make(t);
  const a = (await s.handle('agents.create', [{ name: '干活的' }])) as { id: string };
  s.mailbox.enqueue({ sender: { kind: 'user' }, recipientAgentIds: [a.id], text: '第一条' });
  s.mailbox.enqueue({ sender: { kind: 'user' }, recipientAgentIds: [a.id], text: '第二条' });
  s.mailbox.enqueue({ sender: { kind: 'user' }, recipientAgentIds: [a.id], text: '紧急改方向', priority: 'high' });

  const queued = s.mailbox.listDeliveries(a.id, ['queued']);
  assert.equal(s.mailbox.getMessage(queued[0].messageId)?.text, '紧急改方向', '高优先级要排在最前');
  assert.equal(s.mailbox.getMessage(queued[1].messageId)?.text, '第一条');
  assert.equal(s.mailbox.getMessage(queued[2].messageId)?.text, '第二条');
});
