// 技能与记忆：都落在每个 agent 工作区的隐藏目录 .botstudio 里（跟 Trae 的 .trae、WorkBuddy 的 .workbuddy 一个思路），
// 老板的项目目录保持干净，不会被记忆/技能/插件污染。
//   .botstudio/MEMORY.md         这个队友的长期记忆，每轮自动注入系统提示（截断）
//   .botstudio/skills/<name>/SKILL.md  技能（作业说明书）；每轮只注入索引，agent 用 load_skill 按需读全文
//   .botstudio/plugins/<id>      这个助手加入的插件副本
import fs from 'node:fs';
import path from 'node:path';
import type { AgentConfig, SkillFile, SkillSummary } from '../shared/types.js';
import { asString } from '../shared/utils.js';

/** 助手自己在工作区里的隐藏目录 */
export const AGENT_DIR = '.botstudio';

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const MAX_MEMORY_INJECT = 2_000;

/** 插件带的技能：不属于某个队友的工作区，但对所有队友可用，引用名是 `插件id:技能名` */
export interface ExternalSkill extends SkillSummary {
  plugin: string;
  file: string;
}

export class Knowledge {
  /** 由 Studio 注入：返回某个助手可用的插件技能（工作区已加入的 + 全局启用的） */
  pluginSkills: (agent: AgentConfig) => ExternalSkill[] = () => [];
  memoryPath(agent: AgentConfig): string {
    return path.join(agent.workspacePath, AGENT_DIR, 'MEMORY.md');
  }

  skillsDir(agent: AgentConfig): string {
    return path.join(agent.workspacePath, AGENT_DIR, 'skills');
  }

  getMemory(agent: AgentConfig): string {
    try {
      return fs.readFileSync(this.memoryPath(agent), 'utf8');
    } catch {
      return '';
    }
  }

  setMemory(agent: AgentConfig, text: string): void {
    const t = asString(text, 200_000);
    fs.mkdirSync(path.dirname(this.memoryPath(agent)), { recursive: true });
    fs.writeFileSync(this.memoryPath(agent), t, 'utf8');
  }

  appendMemory(agent: AgentConfig, line: string): void {
    const cur = this.getMemory(agent);
    this.setMemory(agent, `${cur}${cur.endsWith('\n') || !cur ? '' : '\n'}- ${new Date().toISOString().slice(0, 10)} ${line.trim()}\n`);
  }

  #skillPath(agent: AgentConfig, name: string): string {
    if (!NAME_RE.test(name)) throw new Error(`技能名只能用字母、数字、- 和 _：${name}`);
    return path.join(this.skillsDir(agent), name, 'SKILL.md');
  }

  listSkills(agent: AgentConfig): SkillSummary[] {
    const dir = this.skillsDir(agent);
    if (!fs.existsSync(dir)) return [];
    const out: SkillSummary[] = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || !NAME_RE.test(e.name)) continue;
      const file = path.join(dir, e.name, 'SKILL.md');
      if (!fs.existsSync(file)) continue;
      const content = fs.readFileSync(file, 'utf8');
      out.push({ name: e.name, description: describe(content) });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  readSkill(agent: AgentConfig, name: string): SkillFile {
    const p = this.#skillPath(agent, name);
    if (!fs.existsSync(p)) throw new Error(`没有这个技能：${name}`);
    const content = fs.readFileSync(p, 'utf8');
    return { name, description: describe(content), content, path: p };
  }

  /** 读技能：支持 `技能名`（队友自己的）和 `插件id:技能名`（插件提供的） */
  readSkillRef(agent: AgentConfig, ref: string): SkillFile {
    const m = ref.match(/^([a-z0-9][a-z0-9_-]{0,63}):(.+)$/i);
    if (m) {
      const found = this.pluginSkills(agent).find((s) => s.plugin === m[1] && s.name === m[2]);
      if (!found) throw new Error(`没有插件技能：${ref}`);
      const content = fs.readFileSync(found.file, 'utf8');
      return { name: ref, description: describe(content), content, path: found.file };
    }
    return this.readSkill(agent, ref);
  }

  writeSkill(agent: AgentConfig, name: string, content: string): SkillFile {
    const p = this.#skillPath(agent, name);
    const c = asString(content, 500_000);
    if (!c.trim()) throw new Error('技能内容不能为空');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, c, 'utf8');
    return { name, description: describe(c), content: c, path: p };
  }

  deleteSkill(agent: AgentConfig, name: string): void {
    const f = this.readSkill(agent, name);
    // 不真删：挪到 skills/.deleted/<name>-<时间戳>，老板后悔了还能找回
    const trash = path.join(this.skillsDir(agent), '.deleted');
    fs.mkdirSync(trash, { recursive: true });
    fs.renameSync(path.dirname(f.path), path.join(trash, `${name}-${Date.now()}`));
  }

  /** 注入系统提示：记忆 + 技能索引 */
  promptBlock(agent: AgentConfig): string {
    const parts: string[] = [];
    const mem = this.getMemory(agent).trim();
    const cut = mem
      ? mem.length > MAX_MEMORY_INJECT
        ? `${mem.slice(0, MAX_MEMORY_INJECT)}\n…（记忆过长已截断，完整内容在 ${AGENT_DIR}/MEMORY.md）`
        : mem
      : '（还没有记忆。值得长期记住的事用 remember 记，下一条开始就能看到。）';
    parts.push(
      [
        `# 你的长期记忆（${AGENT_DIR}/MEMORY.md，可用 remember 追加）`,
        '记与用的规矩：',
        '- 只记结论、数字、路径、待办；不记寒暄和过程。',
        '- 每条写清来源：老板说的 / 我验证过的 / 队友转述的（转述的要标「未验证」）。',
        '- 结论被推翻不要删，改写成「已废弃：被 <日期> 的 <新结论> 取代」，方便回看为什么改。',
        '- 越靠后的条目越新；和老板最新的话冲突时，以老板最新的话为准，并把旧条目标成已废弃。',
        cut,
      ].join('\n'),
    );
    const skills = this.listSkills(agent);
    const external = this.pluginSkills(agent);
    if (skills.length || external.length) {
      const lines = [
        ...skills.map((s) => `- ${s.name}：${(s.description || '').slice(0, 50) || '（无描述）'}`),
        ...external.map((s) => `- ${s.plugin}:${s.name}：${(s.description || '').slice(0, 50) || '（无描述）'}`),
      ];
      parts.push(`# 你可用的技能（用 load_skill 读取全文再照做；插件技能写成 插件id:技能名）\n${lines.join('\n')}`);
    }
    return parts.join('\n\n');
  }
}

/** 取 frontmatter 里的 description，没有就取第一行非标题文字 */
export function describe(markdown: string): string {
  const fm = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fm) {
    const d = fm[1].match(/^description:\s*(.+)$/m);
    if (d) return d[1].trim().replace(/^["']|["']$/g, '');
  }
  for (const line of markdown.split(/\r?\n/)) {
    const t = line.trim();
    if (t && !t.startsWith('#') && !t.startsWith('---')) return t.slice(0, 160);
  }
  return '';
}
