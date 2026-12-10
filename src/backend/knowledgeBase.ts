// 每个助手的独立知识库：存在它自己的工作区里（.botstudio/knowledge.json），互不干扰。
// v0.3.12 起挪进 .botstudio/（和 MEMORY.md、skills/ 放一起，项目目录不再有裸的 knowledge.json）；
// 老数据在第一次读取时自动搬到新位置，搬不动就继续读老文件，不丢数据。
// 不依赖向量库：用关键词打分检索，够用且可解释（能说清"为什么命中这一条"）。
import fs from 'node:fs';
import path from 'node:path';
import { AGENT_DIR } from './knowledge.js';
import { newId, now } from '../shared/utils.js';

export interface KbEntry {
  id: string;
  title: string;
  body: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  /** 被检索命中过几次（用于"自优化"时判断哪些条目过时） */
  hits: number;
  lastHitAt?: string;
}

const MAX_ENTRIES = 500;
const MAX_BODY = 20_000;

function cleanTags(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean).slice(0, 12);
  if (typeof v === 'string') return v.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean).slice(0, 12);
  return [];
}

export class KnowledgeBase {
  constructor(private readonly fileOf: (workspacePath: string) => string) {}

  static defaultFile(workspacePath: string): string {
    return path.join(workspacePath, AGENT_DIR, 'knowledge.json');
  }

  /** 旧版位置（工作区根目录的裸文件）：只在迁移时读一次 */
  static legacyFile(workspacePath: string): string {
    return path.join(workspacePath, 'knowledge.json');
  }

  #read(workspacePath: string): KbEntry[] {
    const file = this.fileOf(workspacePath);
    const legacy = KnowledgeBase.legacyFile(workspacePath);
    if (!fs.existsSync(file) && fs.existsSync(legacy)) {
      // 老数据迁移：复制到新位置，成功才删老文件；失败就继续读老文件
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.copyFileSync(legacy, file);
        fs.rmSync(legacy, { force: true });
      } catch {
        return this.#parseFile(legacy);
      }
    }
    return this.#parseFile(file);
  }

  #parseFile(file: string): KbEntry[] {
    try {
      if (!fs.existsSync(file)) return [];
      return this.#parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return [];
    }
  }

  #parse(raw: string): KbEntry[] {
    try {
      const j = JSON.parse(raw) as unknown;
      if (!Array.isArray(j)) return [];
      return j
        .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
        .map((x) => ({
          id: String(x.id ?? newId('kb')),
          title: String(x.title ?? '未命名'),
          body: String(x.body ?? ''),
          tags: cleanTags(x.tags),
          createdAt: String(x.createdAt ?? now()),
          updatedAt: String(x.updatedAt ?? now()),
          hits: Number(x.hits ?? 0),
          lastHitAt: x.lastHitAt ? String(x.lastHitAt) : undefined,
        }))
        .slice(0, MAX_ENTRIES);
    } catch {
      return [];
    }
  }

  #write(workspacePath: string, entries: KbEntry[]): void {
    const file = this.fileOf(workspacePath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(entries.slice(0, MAX_ENTRIES), null, 1), 'utf8');
  }

  list(workspacePath: string): KbEntry[] {
    return this.#read(workspacePath).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** 写一条：标题相同视为更新（避免同一件事记十遍） */
  write(workspacePath: string, input: { title: string; body: string; tags?: unknown }): KbEntry {
    const title = String(input.title ?? '').trim().slice(0, 120) || '未命名';
    const body = String(input.body ?? '').trim().slice(0, MAX_BODY);
    if (!body) throw new Error('内容不能为空');
    const entries = this.#read(workspacePath);
    const at = now();
    const same = entries.find((e) => e.title === title);
    if (same) {
      same.body = body;
      same.tags = cleanTags(input.tags);
      same.updatedAt = at;
      this.#write(workspacePath, entries);
      return same;
    }
    const entry: KbEntry = { id: newId('kb'), title, body, tags: cleanTags(input.tags), createdAt: at, updatedAt: at, hits: 0 };
    entries.unshift(entry);
    this.#write(workspacePath, entries);
    return entry;
  }

  remove(workspacePath: string, idOrTitle: string): boolean {
    const entries = this.#read(workspacePath);
    const i = entries.findIndex((e) => e.id === idOrTitle || e.title === idOrTitle);
    if (i < 0) return false;
    entries.splice(i, 1);
    this.#write(workspacePath, entries);
    return true;
  }

  /** 关键词检索：标题权重 3，标签 2，正文 1；命中就累加，并按命中次数记一笔 */
  search(workspacePath: string, query: string, limit = 5): Array<KbEntry & { score: number }> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const terms = [...new Set(q.split(/[\s,，。；;、/|]+/).filter((t) => t.length >= 1))];
    if (!terms.length) return [];
    const entries = this.#read(workspacePath);
    const scored = entries.map((e) => {
      const title = e.title.toLowerCase();
      const body = e.body.toLowerCase();
      const tags = e.tags.join(' ').toLowerCase();
      let score = 0;
      for (const t of terms) {
        if (title.includes(t)) score += 3;
        if (tags.includes(t)) score += 2;
        const hits = body.split(t).length - 1;
        score += Math.min(hits, 5);
      }
      return { ...e, score };
    });
    const hit = scored.filter((e) => e.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
    if (hit.length) {
      const byId = new Map(entries.map((e) => [e.id, e]));
      for (const h of hit) {
        const e = byId.get(h.id);
        if (e) {
          e.hits += 1;
          e.lastHitAt = now();
        }
      }
      this.#write(workspacePath, entries);
    }
    return hit;
  }

  /** 长期没被用到、且重复的条目（给"自优化"提示用） */
  stale(workspacePath: string, days = 90): KbEntry[] {
    const cutoff = Date.now() - days * 24 * 3600 * 1000;
    return this.#read(workspacePath).filter((e) => {
      const t = Date.parse(e.lastHitAt ?? e.updatedAt);
      return Number.isFinite(t) && t < cutoff && e.hits === 0;
    });
  }
}