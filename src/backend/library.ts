// 资料库：把每个助手工作区里的文件汇总成一处（所有文件 / 最近 / 未归档 / 按智能体 / 搜索）。
// 只读扫描 + 归档标记；删除文件不在这里做（避免误删老板的东西）。
import fs from 'node:fs';
import path from 'node:path';
import type { AgentConfig, LibraryItem, LibraryKind, LibraryQuery } from '../shared/types.js';
import type { Db } from './db.js';
import type { AgentStore } from './agents.js';

const SKIP_DIRS = new Set(['.git', 'node_modules', '.trash', '.deleted', '.cache', '.tmp']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico']);
const TEXT_EXT = new Set(['.md', '.txt', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.html', '.yml', '.yaml', '.toml', '.csv', '.log', '.sh', '.bat', '.ps1', '.py', '.go', '.rs', '.java', '.sql']);
const MAX_DEPTH = 6;
const MAX_PER_AGENT = 500;

export class Library {
  constructor(
    private readonly db: Db,
    private readonly agents: AgentStore,
  ) {}

  list(q: LibraryQuery = {}): LibraryItem[] {
    const archived = new Map(this.db.all<{ path: string }>('SELECT path FROM library_archives').map((r) => [normalize(r.path), true]));
    const items: LibraryItem[] = [];
    const agents = q.agentId ? this.agents.list().filter((a) => a.id === q.agentId) : this.agents.list();
    for (const a of agents) {
      for (const it of scanAgent(a)) {
        const isArchived = archived.has(normalize(it.path));
        items.push({ ...it, archived: isArchived });
      }
    }
    const scope = q.scope ?? 'active';
    const needle = (q.q ?? '').trim().toLowerCase();
    const filtered = items.filter((it) => {
      if (scope === 'active' && it.archived) return false;
      if (scope === 'archived' && !it.archived) return false;
      if (needle && !`${it.name} ${it.path} ${it.agentName}`.toLowerCase().includes(needle)) return false;
      return true;
    });
    filtered.sort(q.sort === 'name' ? (x, y) => x.name.localeCompare(y.name) : (x, y) => y.mtime.localeCompare(x.mtime));
    return filtered.slice(0, Math.min(2_000, Math.max(1, q.limit ?? 1_000)));
  }

  archive(paths: string[]): number {
    let n = 0;
    const at = new Date().toISOString();
    for (const p of paths.slice(0, 500)) {
      if (!p || !path.isAbsolute(p)) continue;
      this.db.run('INSERT INTO library_archives (path, at) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET at = excluded.at', normalize(p), at);
      n += 1;
    }
    return n;
  }

  unarchive(paths: string[]): number {
    let n = 0;
    for (const p of paths.slice(0, 500)) {
      if (!p) continue;
      this.db.run('DELETE FROM library_archives WHERE path = ?', normalize(p));
      n += 1;
    }
    return n;
  }
}

function normalize(p: string): string {
  return path.resolve(p).toLowerCase();
}

function kindOf(ext: string): LibraryKind {
  if (IMAGE_EXT.has(ext)) return 'image';
  if (TEXT_EXT.has(ext)) return 'text';
  return 'other';
}

function scanAgent(a: AgentConfig): LibraryItem[] {
  const out: LibraryItem[] = [];
  const root = a.workspacePath;
  if (!root || !fs.existsSync(root)) return out;

  const walk = (dir: string, depth: number) => {
    if (depth > MAX_DEPTH || out.length >= MAX_PER_AGENT) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= MAX_PER_AGENT) return;
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        walk(path.join(dir, e.name), depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      const abs = path.join(dir, e.name);
      let st: fs.Stats;
      try {
        st = fs.statSync(abs);
      } catch {
        continue;
      }
      const ext = path.extname(e.name).toLowerCase();
      out.push({
        path: abs,
        name: e.name,
        ext,
        size: st.size,
        mtime: st.mtime.toISOString(),
        agentId: a.id,
        agentName: a.name,
        kind: kindOf(ext),
        archived: false,
      });
    }
  };

  walk(root, 0);
  return out;
}