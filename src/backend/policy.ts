// 权限策略（授权层的执行者）。三档：
//   workspace 仅工作区：写只能落在工作区/共享目录/附加目录内；只读命令放行，其余命令要批
//   ask       先询问：每个命令、每次写文件都要批
//   full      全权：自动批准
// 例外（不归档位管）：发布/上架/付费这类动作永远是"只有老板能批"，任何档位都不自动放行。
import fs from 'node:fs';
import path from 'node:path';
import type { AccessLevel, AgentConfig } from '../shared/types.js';

export interface Decision {
  allowed: boolean;
  approval: 'none' | 'auto' | 'ask';
  reason: string;
}

const READ_ONLY_COMMANDS: RegExp[] = [
  /^(?:ls|dir|pwd|cd|type|cat|head|tail|echo|where|which|wc)\b/i,
  /^git\s+(?:status|log|diff|show|branch|rev-parse)\b/i,
  /^node\s+(?:--version|--check|-v|v)\b/i,
  /^node\s+--test\b/i,
  /^npm\s+(?:ls|view|config\s+get)\b/i,
];

export function isInside(root: string, target: string): boolean {
  const r = path.resolve(root);
  const t = path.resolve(target);
  const rel = path.relative(r, t);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function realPathOrSelf(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    // 目标还不存在（新建文件）：解析到已存在的最近一级目录
    let dir = path.resolve(p);
    const parts: string[] = [];
    for (;;) {
      if (fs.existsSync(dir)) return path.join(fs.realpathSync.native(dir), ...parts.reverse());
      const parent = path.dirname(dir);
      if (parent === dir) return path.resolve(p);
      parts.push(path.basename(dir));
      dir = parent;
    }
  }
}

export class Policy {
  private readonly roots: string[];

  constructor(
    private readonly agent: AgentConfig,
    sharedRoot: string,
    /** 档位每次现取：老板在一轮对话中途改了权限，后续动作要立刻按新档位走，不能沿用开轮时的快照 */
    private readonly accessOf?: () => AccessLevel | undefined,
  ) {
    this.roots = [agent.workspacePath, sharedRoot, ...agent.additionalFolders].map((p) => path.resolve(p));
  }

  private get access(): AccessLevel {
    return this.accessOf?.() ?? this.agent.access;
  }

  get level(): AccessLevel {
    return this.access;
  }

  writableRoots(): string[] {
    return [...this.roots];
  }

  /** 写文件：是否在允许范围内 + 要不要批 */
  checkWrite(target: string): Decision {
    const real = realPathOrSelf(target);
    const inside = this.roots.some((r) => isInside(realPathOrSelf(r), real));
    if (this.access === 'full') return { allowed: true, approval: 'auto', reason: '全权：自动批准' };
    if (this.access === 'ask') return { allowed: false, approval: 'ask', reason: '先询问：每次写文件都要批准' };
    if (inside) return { allowed: true, approval: 'none', reason: '仅工作区：目标在允许范围内' };
    return { allowed: false, approval: 'ask', reason: `仅工作区：目标 ${target} 不在工作区与允许目录内` };
  }

  checkCommand(command: string): Decision {
    const cmd = command.trim();
    if (this.access === 'full') return { allowed: true, approval: 'auto', reason: '全权：自动批准' };
    if (this.access === 'workspace' && READ_ONLY_COMMANDS.some((re) => re.test(cmd))) {
      return { allowed: true, approval: 'none', reason: '仅工作区：只读命令放行' };
    }
    return { allowed: false, approval: 'ask', reason: this.access === 'ask' ? '先询问：每条命令都要批准' : '仅工作区：非只读命令要批准' };
  }

  /** 读文件：三档都允许读（与主流沙箱一致：限制写，不限制读） */
  checkRead(_target: string): Decision {
    return { allowed: true, approval: 'none', reason: '读取不限制' };
  }
}
