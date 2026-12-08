// 插件系统：一个插件 = 一个目录 + plugin.json 清单。
//   kind: 'skills'   提供 SKILL.md（给所有队友的技能，启用后注入索引、按需 load_skill）
//         'pipeline' 提供一条流水线（entry 指向一个模块，导出 run/status/continue/drill）
// 内置插件在 studio/plugins/*，用户插件在 <数据目录>/plugins/*。启停记在设置里。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PluginView, SkillSummary, ToolRequirement, WorkflowTemplate } from '../shared/types.js';
import { AGENT_DIR, describe } from './knowledge.js';

export type { PluginView };

export interface PluginManifest {
  id: string;
  name: string;
  description: string;
  version: string;
  /** 展示用 */
  color?: string;
  author?: string;
  kind: 'skills' | 'pipeline' | 'workflow' | 'mcp';
  /** 业务分类：game / web / docs / data / media / auto / research / ops（写在 plugin.json） */
  category?: string;
  /** SKILL.md 相对路径列表（kind=skills） */
  skills?: string[];
  /** 本地 stdio MCP Server（kind=mcp）：加入插件后按助手启动，工具注入给模型 */
  mcp?: { command: string; args?: string[]; env?: Record<string, string> };
  /** 流水线入口模块相对路径，导出 { run, status, continue, drill }（kind=pipeline） */
  pipeline?: { entry: string; title: string };
  /** 工作流图（kind=workflow）：启用后可在工作流页"从插件新建" */
  workflows?: WorkflowTemplate[];
  /** 里程碑/阶段（可选，供市场页展示） */
  stages?: string[];
  /** 依赖的外部工具（如 Blender 便携版）：装好后由 toolchain 下载，路径注入 MCP 环境变量 */
  requires?: ToolRequirement[];
}

export interface PipelineModule {
  run(goal: string, opts?: { resume?: boolean }): Promise<unknown>;
  status(): Promise<unknown> | unknown;
  continue(opts?: { answer?: string; decision?: string }): Promise<unknown>;
  drill(id: string): unknown;
}

export class Plugins {
  constructor(
    readonly builtinRoot: string,
    readonly userRoot: string,
    private readonly enabled: () => string[],
    private readonly setEnabled: (ids: string[]) => void,
    /** 依赖工具的路径注入（BOT_TOOL_BLENDER=…）；没装就是空对象 */
    private readonly toolEnv: (p: PluginManifest) => Record<string, string> = () => ({}),
  ) {
    fs.mkdirSync(userRoot, { recursive: true });
  }

  list(): PluginView[] {
    const on = new Set(this.enabled());
    // 用户目录优先：装了同 id 的市场/自定义插件时，覆盖内置的同名插件（否则界面会显示成内置那份，用户以为没装上）
    const byId = new Map<string, PluginView>();
    for (const p of [...this.#scan(this.userRoot, 'user'), ...this.#scan(this.builtinRoot, 'builtin')]) {
      if (!byId.has(p.id)) byId.set(p.id, { ...p, enabled: on.has(p.id) });
    }
    return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  #scan(root: string, source: 'builtin' | 'user' | 'workspace'): PluginView[] {
    if (!fs.existsSync(root)) return [];
    const out: PluginView[] = [];
    for (const d of fs.readdirSync(root, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const file = path.join(root, d.name, 'plugin.json');
      if (!fs.existsSync(file)) continue;
      try {
        const m = JSON.parse(fs.readFileSync(file, 'utf8')) as PluginManifest;
        if (!m.id || !m.name) throw new Error('id/name 必填');
        const skillSummaries = (m.skills ?? []).map((s) => {
          const content = fs.readFileSync(path.join(root, d.name, s), 'utf8');
          return { name: path.basename(path.dirname(s)), description: describe(content) };
        });
        out.push({ ...m, id: m.id, enabled: false, source, path: path.join(root, d.name), skillSummaries });
      } catch (e) {
        out.push({ id: `${source}:${d.name}`, name: d.name, description: `清单损坏：${(e as Error).message}`, version: '?', kind: 'skills', enabled: false, source, path: path.join(root, d.name), skillSummaries: [] });
      }
    }
    return out;
  }

  get(id: string): PluginView | undefined {
    return this.list().find((p) => p.id === id);
  }

  /** 忘掉已加载的流水线模块（切换启停或改插件后必须重载） */
  forget(id?: string): void {
    if (id) this.pipelines.delete(id);
    else this.pipelines.clear();
  }

  set(id: string, enabled: boolean): PluginView {
    const p = this.get(id);
    if (!p) throw new Error(`没有这个插件：${id}`);
    const cur = new Set(this.enabled());
    if (enabled) cur.add(id);
    else cur.delete(id);
    this.setEnabled([...cur]);
    return { ...p, enabled };
  }

  /** 启用的工作流插件 → 模板清单（供工作流页"从插件新建"） */
  workflowTemplates(): Array<{ pluginId: string; pluginName: string; index: number; title: string; description?: string; nodeCount: number }> {
    const out: Array<{ pluginId: string; pluginName: string; index: number; title: string; description?: string; nodeCount: number }> = [];
    for (const p of this.list()) {
      if (!p.enabled || !(p.workflows ?? []).length) continue;
      (p.workflows ?? []).forEach((w, i) => {
        if (!w?.title || !Array.isArray(w.nodes)) return;
        out.push({ pluginId: p.id, pluginName: p.name, index: i, title: w.title, description: w.description, nodeCount: w.nodes.length });
      });
    }
    return out;
  }

  /** 取某个插件里的工作流模板原文 */
  workflowTemplate(pluginId: string, index: number) {
    const p = this.get(pluginId);
    if (!p) throw new Error(`没有这个插件：${pluginId}`);
    if (!p.enabled) throw new Error(`插件「${p.name}」未启用`);
    const w = (p.workflows ?? [])[index];
    if (!w) throw new Error(`插件「${p.name}」里没有第 ${index + 1} 个工作流`);
    return w;
  }

  // ===== 助手级：把插件加入某个助手的工作区（<工作区>/.botstudio/plugins/<插件id>） =====
  /** 助手工作区的插件目录 */
  agentPluginsDir(workspacePath: string): string {
    return path.join(workspacePath, AGENT_DIR, 'plugins');
  }

  /** 某个助手已加入的插件（工作区里的副本，恒为启用状态） */
  listForAgent(workspacePath: string): PluginView[] {
    return this.#scan(this.agentPluginsDir(workspacePath), 'workspace').map((p) => ({ ...p, enabled: true }));
  }

  /** 可加入的插件清单：本地已安装的全部，并标出该助手是否已加入 */
  availableForAgent(workspacePath: string): Array<PluginView & { joined: boolean }> {
    const joined = new Set(this.listForAgent(workspacePath).map((p) => p.id));
    return this.list().map((p) => ({ ...p, joined: joined.has(p.id) }));
  }

  /** 把插件复制进助手工作区；已经加入过就原样返回 */
  joinAgent(workspacePath: string, id: string): PluginView {
    const dir = this.agentPluginsDir(workspacePath);
    const dest = path.join(dir, id);
    if (!fs.existsSync(path.join(dest, 'plugin.json'))) {
      const src = this.get(id);
      if (!src) throw new Error(`没有这个插件：${id}`);
      fs.mkdirSync(dir, { recursive: true });
      fs.cpSync(src.path, dest, { recursive: true, filter: (s) => !/node_modules|[\\/]\.git([\\/]|$)/.test(s) });
    }
    const p = this.listForAgent(workspacePath).find((x) => x.id === id);
    if (!p) throw new Error(`加入后找不到插件：${id}`);
    return p;
  }

  /** 从助手工作区移除（挪进 plugins/.removed，不真删，老板后悔还能找回） */
  leaveAgent(workspacePath: string, id: string): void {
    const p = this.listForAgent(workspacePath).find((x) => x.id === id);
    if (!p) throw new Error(`这个助手没有加入插件：${id}`);
    const trash = path.join(this.agentPluginsDir(workspacePath), '.removed');
    fs.mkdirSync(trash, { recursive: true });
    fs.renameSync(p.path, path.join(trash, `${id}-${Date.now()}`));
  }

  /**
   * 某个助手已加入的 MCP 插件 → stdio server 清单（用于启动并把工具注入给模型）。
   * 不要求 kind=mcp：组合插件（技能包 + 随包 MCP）只要写了 mcp 就要生效。
   */
  mcpServers(workspacePath: string): Array<{ id: string; name: string; command: string; args: string[]; env: Record<string, string> }> {
    return this.listForAgent(workspacePath)
      .filter((p) => Boolean(p.mcp?.command))
      .map((p) => ({
        id: p.id,
        name: p.name,
        command: p.mcp!.command,
        args: p.mcp!.args ?? [],
        env: { ...(p.mcp!.env ?? {}), ...this.toolEnv(p) },
      }));
  }

  /** 某个助手可用的插件技能：工作区副本优先，其次全局启用的插件 */
  agentSkills(workspacePath: string): Array<SkillSummary & { plugin: string; file: string }> {
    return this.#collectSkills(this.listForAgent(workspacePath), false);
  }

  #collectSkills(list: PluginView[], onlyEnabled = true): Array<SkillSummary & { plugin: string; file: string }> {
    const out: Array<SkillSummary & { plugin: string; file: string }> = [];
    for (const p of list) {
      if (onlyEnabled && !p.enabled) continue;
      for (const [i, s] of (p.skills ?? []).entries()) out.push({ ...p.skillSummaries[i], name: p.skillSummaries[i]?.name ?? path.basename(s), plugin: p.id, file: path.join(p.path, s) });
    }
    return out;
  }

  /** 启用的技能插件 → 技能列表（供注入系统提示） */
  skills(): Array<SkillSummary & { plugin: string; file: string }> {
    return this.#collectSkills(this.list());
  }

  /** 读技能：先找助手工作区里的副本，再找本地安装的插件 */
  readSkill(plugin: string, name: string, workspacePath?: string): string {
    const pools = workspacePath ? [this.agentSkills(workspacePath), this.skills()] : [this.skills()];
    for (const pool of pools) {
      const s = pool.find((x) => x.plugin === plugin && x.name === name);
      if (s) return fs.readFileSync(s.file, 'utf8');
    }
    throw new Error(`插件 ${plugin} 里没有技能 ${name}`);
  }

  /**
   * 启用的流水线插件 → 入口模块（懒加载、带缓存）。
   * 入口模块导出 `pipeline`（对象）或 `create(ctx)`（工厂，ctx 带 legacyBotRoot 等）。
   */
  pipelines = new Map<string, PipelineModule>();
  async pipeline(id: string, ctx: Record<string, unknown> = {}): Promise<PipelineModule> {
    const cached = this.pipelines.get(id);
    if (cached) return cached;
    const p = this.get(id);
    if (!p || p.kind !== 'pipeline' || !p.pipeline) throw new Error(`插件 ${id} 不是流水线插件`);
    if (!p.enabled) throw new Error(`插件 ${p.id} 未启用`);
    const mod = (await import(pathToFileURL(path.join(p.path, p.pipeline.entry)).href)) as { pipeline?: PipelineModule; create?: (ctx: Record<string, unknown>) => PipelineModule | Promise<PipelineModule> };
    const m = mod.pipeline ?? (await mod.create?.(ctx));
    if (!m) throw new Error(`插件 ${id} 的入口没有导出 pipeline 或 create`);
    this.pipelines.set(id, m);
    return m;
  }

  /**
   * 把一个目录安装为用户插件（整份复制；同 id 已装则把旧的挪进 .trash，可回滚）。
   * 用户插件目录优先于内置：改了技能/清单直接重装就生效，不用重新发版。
   */
  install(fromDir: string): PluginView {
    const src = path.resolve(fromDir);
    const mfFile = path.join(src, 'plugin.json');
    if (!fs.existsSync(mfFile)) throw new Error('这个文件夹里没有 plugin.json（要选插件目录本身）');
    const mf = JSON.parse(fs.readFileSync(mfFile, 'utf8')) as PluginManifest;
    if (!mf.id || !/^[\w.-]+$/.test(mf.id)) throw new Error(`plugin.json 的 id 不合法：${mf.id ?? '空'}`);
    if (!mf.name) throw new Error('plugin.json 缺少 name');
    const dest = path.join(this.userRoot, mf.id);
    if (fs.existsSync(dest)) {
      const trash = path.join(this.userRoot, '.trash');
      fs.mkdirSync(trash, { recursive: true });
      fs.renameSync(dest, path.join(trash, `${mf.id}-${Date.now()}`));
    }
    fs.mkdirSync(dest, { recursive: true });
    fs.cpSync(src, dest, { recursive: true, filter: (s) => !/node_modules|[\\/]\.git([\\/]|$)/.test(s) });
    this.forget(mf.id);
    const p = this.get(mf.id);
    if (!p) throw new Error('安装后找不到插件（清单可能损坏）');
    return p;
  }
}
