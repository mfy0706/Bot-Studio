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
  const file = path.join(agent!.workspacePath, 'skills', '需求拆解', 'SKILL.md');
  assert.ok(fs.existsSync(file), '技能文件应写到它自己的工作区');
  assert.match(fs.readFileSync(file, 'utf8'), /验收标准/);
  assert.match(agent!.instructions ?? '', /不猜/, '规则要写进 instructions');
});
