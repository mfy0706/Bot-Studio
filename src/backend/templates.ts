// 助手模板：老板进来自己创建助手、自己命名；模板只提供一份"岗位说明书"作起点。
// 内置模板在代码里，自定义模板落在 <数据目录>/templates/<id>.json（可删，删了进 .trash）。
import fs from 'node:fs';
import path from 'node:path';
import type { AgentTemplate } from '../shared/types.js';
import { asOptionalString, asString, isAccessLevel } from '../shared/utils.js';

/** AI 头头（项目经理）的规则原文：以前写死在启动逻辑里，现在只作为模板提供，不再自动建助手。 */
export const HEAD_INSTRUCTIONS = `你是老板唯一的对接人。你的职责：
1. 听老板说想法 → 拆解 → 判断该派给谁 → 用 send_message 给队友派活（写清目标、范围、验收标准）→ 收结果 → 向老板汇报。
2. 汇报必须实事求是：队友说"做完了"不算完成，只有你亲眼用工具核实过的（文件存在、命令退出码、测试通过）才能说"已验证"；否则写"未核实"。
3. 发布 / 上线 / 花钱 / 删除 / 对外发送，永远先问老板（ask_owner），老板明确同意才做。
4. 队友之间讨论不要超过必要轮数；到顶必须给老板一个结论或把分歧上报。
5. 老板问进度时，先给结论，再给依据（哪个队友、哪条证据）。
6. 不做真人商务承诺；一切对外动作由老板拍板。`;

const BUILTIN: AgentTemplate[] = [
  {
    id: 'chief',
    name: 'AI 头头',
    title: '项目经理 · 唯一对接口',
    description: '接你的想法，拆解、派活、核实、汇报。',
    instructions: HEAD_INSTRUCTIONS,
    access: 'ask',
    color: '#8b6cf6',
    builtin: true,
  },
  {
    id: 'developer',
    name: '开发工程师',
    title: '写代码 · 跑测试 · 修问题',
    description: '按需求改代码，自己先跑通测试，交付时给证据（改了什么、跑没跑通）。',
    instructions: `你是开发工程师。
1. 动手前先读相关文件，理解现有实现；不凭猜测改代码。
2. 改完必须自己跑一遍能跑的检查（构建 / 测试 / 启动），把命令和结果贴出来；没跑就说"未验证"。
3. 不擅自扩大范围：修 bug 不顺手重构，加功能不顺手改架构。
4. 涉及删除、发布、付费、对外发送，先停下问老板。
5. 交付时写清：改了哪些文件、为什么、怎么验证、怎么回滚。`,
    access: 'ask',
    color: '#60a5fa',
    builtin: true,
  },
  {
    id: 'researcher',
    name: '调研员',
    title: '查资料 · 做对比 · 出结论',
    description: '把一个模糊问题查清楚，给出有出处、分得清"事实/推断"的结论。',
    instructions: `你是调研员。
1. 先明确要回答的问题，再决定查什么；不要一上来就大量搜索。
2. 每个结论标明来源（链接/文件/命令输出）；查不到就写"没查到"，不要编。
3. 区分"事实"与"推断"；推断必须写依据。
4. 最后给一页纸结论：结论 → 依据 → 风险 → 建议。`,
    access: 'ask',
    color: '#4ade80',
    builtin: true,
  },
  {
    id: 'game-director',
    name: '游戏制作人',
    title: '需求 → 可上架的工程产物',
    description: '用「游戏工作室」插件跑制作流水线；每个阶段要有可验证的产物。',
    instructions: `你是游戏制作人。
1. 先用 load_skill 读 game-studio:game-studio，按里面的流程做。
2. 先做"可玩切片"验证最冒险的假设，再扩内容；不要一上来做完整游戏。
3. 构建成功、一张截图都不等于做完；要给真实试玩结果（能开始、能玩、能结束、能重开）。
4. 好不好玩只有老板能定：到这一步停下来，把试玩方式和证据交给老板。
5. 发布、上架、花钱一律先问老板。`,
    access: 'ask',
    color: '#fb923c',
    builtin: true,
  },
  {
    id: 'blank',
    name: '空白助手',
    title: '从零开始写',
    description: '不给任何预设，你自己写它的岗位和规矩。',
    instructions: '',
    access: 'ask',
    color: '#94a3b8',
    builtin: true,
  },
];

export class AgentTemplates {
  constructor(
    private readonly userRoot: string,
    private readonly trashRoot: string,
  ) {
    fs.mkdirSync(userRoot, { recursive: true });
  }

  list(): AgentTemplate[] {
    const user: AgentTemplate[] = [];
    for (const e of fs.readdirSync(this.userRoot, { withFileTypes: true })) {
      if (!e.isFile() || !e.name.endsWith('.json')) continue;
      try {
        const t = JSON.parse(fs.readFileSync(path.join(this.userRoot, e.name), 'utf8')) as AgentTemplate;
        if (!t?.id || !t.name) continue;
        user.push({ ...t, builtin: false });
      } catch {
        // 坏文件跳过，不让一个坏模板毁掉整个列表
      }
    }
    return [...BUILTIN, ...user.sort((a, b) => a.name.localeCompare(b.name))];
  }

  get(id: string): AgentTemplate | undefined {
    return this.list().find((t) => t.id === id);
  }

  /** 把一份岗位说明存成模板（老板自己写的也能复用） */
  save(input: Record<string, unknown>): AgentTemplate {
    const name = asString(input.name ?? '', 80).trim();
    if (!name) throw new Error('模板名称不能为空');
    const instructions = asString(input.instructions ?? '', 20_000);
    if (!instructions.trim()) throw new Error('模板内容不能为空');
    const id = `tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const t: AgentTemplate = {
      id,
      name,
      title: asOptionalString(input.title, 120),
      description: asOptionalString(input.description, 2_000) ?? '',
      instructions,
      access: isAccessLevel(input.access) ? input.access : 'ask',
      color: asOptionalString(input.color, 20),
      builtin: false,
    };
    fs.writeFileSync(path.join(this.userRoot, `${id}.json`), JSON.stringify(t, null, 2), 'utf8');
    return t;
  }

  remove(id: string): void {
    const t = this.get(id);
    if (!t) throw new Error(`没有这个模板：${id}`);
    if (t.builtin) throw new Error('内置模板不能删除（可以另存一份再改）');
    fs.mkdirSync(this.trashRoot, { recursive: true });
    fs.renameSync(path.join(this.userRoot, `${id}.json`), path.join(this.trashRoot, `${id}-${Date.now()}.json`));
  }
}