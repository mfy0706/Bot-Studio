// 任务隔离副本（git worktree）+ 改动行内批注。
// 为什么自己建 worktree：traecli 的 --worktree 只在交互模式里有，headless 的 exec 没有这个参数，
// 所以这里直接调 git worktree add，任务派活时把工作目录指过去，主仓库不动。
// 建不出来（不是 git 仓库 / 仓库还没有提交 / 文件被占用）一律如实返回原因，不假装成功。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DiffFile, DiffHunk, DiffNote, TaskDiff, TaskWorktree, TaskWorktreeStatus } from '../shared/types.js';
import { newId } from '../shared/utils.js';
import type { Db } from './db.js';
import { track } from './procs.js';

/** 一次 diff 最多回多少行（再多界面也看不动，按文件标截断） */
const MAX_TOTAL_LINES = 3_000;
/** 新文件最多展示多少行 */
const MAX_NEW_FILE_LINES = 400;
/** 超过这个体积的新文件按二进制处理，不解析 */
const MAX_NEW_FILE_BYTES = 512 * 1024;

interface WorktreeRow {
  task_id: string;
  repo: string;
  path: string;
  branch: string;
  created_at: string;
}

interface NoteRow {
  id: string;
  task_id: string;
  repo: string;
  file: string;
  side: string;
  line: number;
  line_text: string;
  body: string;
  author: string;
  status: string;
  created_at: string;
}

export interface WorktreeDeps {
  db: Db;
  /** 副本放哪：<数据目录>/worktrees/<taskId>/<仓库名>-<hash> */
  root: string;
  log: (s: string) => void;
}

function runGit(args: string[], cwd?: string, timeoutMs = 60_000): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let settled = false;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      resolve({ code, out, err });
    };
    let child;
    try {
      child = track(
        spawn('git', args, {
          cwd,
          windowsHide: true,
          // 不给密码提示留机会：这里的 git 都是纯本地操作，卡住就是出问题
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
        }),
      );
    } catch (e) {
      resolve({ code: null, out: '', err: (e as Error).message });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // 已经退了
      }
      finish(null);
    }, timeoutMs);
    child.stdout?.on('data', (d: Buffer) => {
      out += d.toString('utf8');
    });
    child.stderr?.on('data', (d: Buffer) => {
      err += d.toString('utf8');
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      finish(null);
      err += e.message;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish(code);
    });
  });
}

function firstLine(s: string): string {
  return (s.trim().split(/\r?\n/).find((x) => x.trim()) ?? '').trim();
}

/** 把 git 的报错翻成人话（翻不出来就原样带上，别猜） */
function friendly(err: string, out: string): string {
  const text = `${err}\n${out}`;
  const msg = firstLine(err) || firstLine(out);
  if (/invalid reference: HEAD|not a valid object name HEAD/i.test(text)) return '仓库还没有任何提交，先在主仓库提交一次再用隔离副本';
  if (/not a git repository/i.test(text)) return '不是 git 仓库';
  if (/already exists/i.test(text)) return '副本目录或分支已存在，先删掉旧副本再建';
  if (/is a missing but already registered worktree/i.test(text)) return 'git 里登记了旧的副本路径，已执行 prune，请再点一次「建副本」';
  return msg ? `git worktree 失败：${msg.slice(0, 300)}` : 'git worktree 失败（没有输出原因）';
}

/** 解析统一 diff 文本（git diff 的输出） */
export function parsePatch(patch: string, budget: { left: number }): DiffFile[] {
  const files: DiffFile[] = [];
  let cur: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  for (const raw of patch.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('diff --git ')) {
      // 文件名先从这行取（删除的文件后面只有 +++ /dev/null，二进制文件连 --- / +++ 都没有）
      const m = /^diff --git (.+) (.+)$/.exec(line);
      const tail = m?.[2] ?? '';
      cur = { path: tail.startsWith('b/') ? tail.slice(2) : tail, status: 'modified', additions: 0, deletions: 0, hunks: [] };
      files.push(cur);
      hunk = null;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('new file mode')) {
      cur.status = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode')) {
      cur.status = 'deleted';
      continue;
    }
    if (line.startsWith('rename from ')) {
      cur.status = 'renamed';
      continue;
    }
    if (line.startsWith('rename to ')) {
      cur.status = 'renamed';
      cur.path = line.slice('rename to '.length).trim();
      continue;
    }
    if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      cur.status = 'binary';
      continue;
    }
    if (line.startsWith('--- ')) {
      if (line.slice(4).trim() === '/dev/null') cur.status = 'added';
      continue;
    }
    if (line.startsWith('+++ ')) {
      const p = line.slice(4).trim();
      if (p === '/dev/null') cur.status = 'deleted';
      else cur.path = p.replace(/^b\//, '');
      continue;
    }
    if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (!m) continue;
      oldNo = Number(m[1]);
      newNo = Number(m[2]);
      hunk = { header: line, lines: [] };
      cur.hunks.push(hunk);
      continue;
    }
    if (!hunk || line === '') continue;
    if (line.startsWith('\\')) continue; // \ No newline at end of file
    const mark = line[0];
    const text = line.slice(1);
    if (mark === ' ') {
      if (budget.left <= 0) {
        cur.truncated = true;
        continue;
      }
      budget.left--;
      hunk.lines.push({ kind: 'ctx', oldLine: oldNo++, newLine: newNo++, text });
    } else if (mark === '+') {
      if (budget.left <= 0) {
        cur.truncated = true;
        continue;
      }
      budget.left--;
      cur.additions++;
      hunk.lines.push({ kind: 'add', newLine: newNo++, text });
    } else if (mark === '-') {
      if (budget.left <= 0) {
        cur.truncated = true;
        continue;
      }
      budget.left--;
      cur.deletions++;
      hunk.lines.push({ kind: 'del', oldLine: oldNo++, text });
    }
  }
  return files.filter((f) => f.path);
}

export class Worktrees {
  constructor(private readonly deps: WorktreeDeps) {}

  // ===== 副本 =====

  /** 只看现成的（不建），顺带把建不了的原因列出来 */
  async list(taskId: string): Promise<TaskWorktreeStatus> {
    const scanned = await this.#scan(taskId);
    const rows = new Map(this.#rows(taskId).map((r) => [r.repo, r]));
    const items: TaskWorktree[] = [];
    const skipped = [...scanned.skipped];
    for (const { root } of scanned.roots) {
      const r = rows.get(root);
      if (!r) continue;
      if (await this.#valid(r)) items.push(r);
      else skipped.push({ folder: root, reason: '隔离副本目录已被删掉，点「建副本」重新建一个' });
    }
    return { items, skipped };
  }

  /** 建（缺的才建，已有的复用）：任务派活前调一次 */
  async ensure(taskId: string): Promise<TaskWorktreeStatus> {
    const scanned = await this.#scan(taskId);
    const known = new Map(this.#rows(taskId).map((r) => [r.repo, r]));
    const items: TaskWorktree[] = [];
    const skipped = [...scanned.skipped];
    let error: string | undefined;
    for (const { root } of scanned.roots) {
      const prev = known.get(root);
      if (prev && (await this.#valid(prev))) {
        items.push(prev);
        continue;
      }
      if (prev) await this.#forget(prev);
      const made = await this.#create(taskId, root);
      if (made.error) {
        error = made.error;
        this.deps.log(`隔离副本建不出来（${root}）：${made.error}`);
        continue;
      }
      if (made.item) items.push(made.item);
    }
    return { items, skipped, error };
  }

  /** 删副本（工作分支留着，下次建副本能接上之前的提交） */
  async remove(taskId: string, repo?: string): Promise<TaskWorktreeStatus> {
    const rows = this.#rows(taskId).filter((r) => !repo || r.repo === repo);
    const errors: string[] = [];
    for (const r of rows) {
      const g = await runGit(['-C', r.repo, 'worktree', 'remove', '--force', r.path]);
      if (g.code !== 0 && fs.existsSync(r.path)) {
        // Windows 上有文件被占用时 git 删不掉，兜底直接删目录，再让 git 忘掉登记
        try {
          fs.rmSync(r.path, { recursive: true, force: true });
        } catch {
          // 删不掉就下面如实报
        }
        await runGit(['-C', r.repo, 'worktree', 'prune']);
        if (fs.existsSync(r.path)) {
          errors.push(`${r.path} 删不掉（可能有文件被程序占用）：${(firstLine(g.err) || firstLine(g.out)).slice(0, 200)}`);
          continue;
        }
      } else {
        await runGit(['-C', r.repo, 'worktree', 'prune']);
      }
      this.deps.db.transact(() => {
        this.deps.db.run('DELETE FROM task_worktrees WHERE task_id = ? AND repo = ?', r.taskId, r.repo);
        this.deps.db.run('DELETE FROM diff_notes WHERE task_id = ? AND repo = ?', r.taskId, r.repo);
      });
    }
    const out = await this.list(taskId);
    return { ...out, error: errors[0] };
  }

  /** 看改动：逐个副本跑 git diff HEAD（含未跟踪文件），解析成按行的结构 */
  async diff(taskId: string): Promise<TaskDiff[]> {
    const out: TaskDiff[] = [];
    for (const wt of this.#rows(taskId)) {
      const base: TaskDiff = { taskId, repo: wt.repo, worktree: wt.path, branch: wt.branch, files: [], additions: 0, deletions: 0 };
      if (!fs.existsSync(wt.path)) {
        out.push({ ...base, error: '副本目录不存在了（可能被手动删掉），重建一个再看改动' });
        continue;
      }
      const budget = { left: MAX_TOTAL_LINES };
      const patch = await runGit(['-C', wt.path, 'diff', '--no-color', '--no-ext-diff', '-M', 'HEAD']);
      if (patch.code !== 0) {
        out.push({ ...base, error: friendly(patch.err, patch.out) });
        continue;
      }
      const files = parsePatch(patch.out, budget);
      for (const f of await this.#untracked(wt.path, budget)) files.push(f);
      files.sort((a, b) => a.path.localeCompare(b.path));
      out.push({
        ...base,
        files,
        additions: files.reduce((n, f) => n + f.additions, 0),
        deletions: files.reduce((n, f) => n + f.deletions, 0),
      });
    }
    return out;
  }

  // ===== 批注 =====

  notes(taskId: string): DiffNote[] {
    return this.deps.db
      .all<NoteRow>('SELECT * FROM diff_notes WHERE task_id = ? ORDER BY created_at, line', taskId)
      .map(toNote);
  }

  addNote(input: Record<string, unknown>): DiffNote[] {
    const taskId = String(input.taskId ?? '').trim();
    if (!taskId) throw new Error('缺少任务');
    const file = String(input.file ?? '').trim().slice(0, 500);
    if (!file) throw new Error('缺少文件');
    const body = String(input.body ?? '').trim().slice(0, 2_000);
    if (!body) throw new Error('批注不能为空');
    const line = Math.max(0, Math.floor(Number(input.line ?? 0)) || 0);
    const side = input.side === 'old' ? 'old' : 'new';
    const repo = String(input.repo ?? '').trim().slice(0, 1_000);
    const note: DiffNote = {
      id: newId('dn'),
      taskId,
      repo,
      file,
      side,
      line,
      lineText: String(input.lineText ?? '').slice(0, 500),
      body,
      author: String(input.author ?? '老板').slice(0, 60) || '老板',
      status: 'open',
      createdAt: new Date().toISOString(),
    };
    this.deps.db.run(
      'INSERT INTO diff_notes (id, task_id, repo, file, side, line, line_text, body, author, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      note.id, note.taskId, note.repo, note.file, note.side, note.line, note.lineText, note.body, note.author, note.status, note.createdAt,
    );
    return this.notes(taskId);
  }

  removeNote(id: string): DiffNote[] {
    const row = this.deps.db.get<NoteRow>('SELECT * FROM diff_notes WHERE id = ?', id);
    if (!row) throw new Error('没有这条批注');
    this.deps.db.run('DELETE FROM diff_notes WHERE id = ?', id);
    return this.notes(row.task_id);
  }

  /** 把还没回传的批注拼成一条指令（真正发给谁由调用方决定） */
  compose(taskId: string, taskName: string): { text: string; ids: string[] } | null {
    const open = this.notes(taskId).filter((n) => n.status === 'open');
    if (open.length === 0) return null;
    const works = this.#rows(taskId);
    const byRepo = new Map<string, DiffNote[]>();
    for (const n of open) {
      const list = byRepo.get(n.repo) ?? [];
      list.push(n);
      byRepo.set(n.repo, list);
    }
    const lines: string[] = [`【代码批注：请逐条改掉】任务「${taskName}」的隔离副本里，老板按行标了 ${open.length} 条批注。`, ''];
    for (const [repo, list] of byRepo) {
      const wt = works.find((w) => w.repo === repo);
      lines.push(`副本：${wt?.path ?? '（副本已删除）'}${wt ? `（分支 ${wt.branch}）` : ''}`);
      lines.push(`主仓库 ${repo} 不要动，所有改动都在副本里做。`);
      lines.push('');
      list.forEach((n, i) => {
        lines.push(`${i + 1}. ${n.file}:${n.line}（${n.side === 'new' ? '新代码' : '被删掉的旧代码'}）`);
        if (n.lineText.trim()) lines.push(`   当前这行：${n.lineText.trim().slice(0, 200)}`);
        lines.push(`   批注：${n.body}`);
      });
      lines.push('');
    }
    lines.push('改完回一句「改了哪几条、改成什么样」，我要逐条核对。');
    return { text: lines.join('\n'), ids: open.map((n) => n.id) };
  }

  markSent(ids: string[]): void {
    if (ids.length === 0) return;
    this.deps.db.transact(() => {
      for (const id of ids) this.deps.db.run(`UPDATE diff_notes SET status = 'sent' WHERE id = ?`, id);
    });
  }

  // ===== 内部 =====

  #rows(taskId: string): TaskWorktree[] {
    return this.deps.db
      .all<WorktreeRow>('SELECT * FROM task_worktrees WHERE task_id = ? ORDER BY created_at', taskId)
      .map((r) => ({ taskId: r.task_id, repo: r.repo, path: r.path, branch: r.branch, createdAt: r.created_at }));
  }

  /** 任务的文件夹里哪些是真 git 仓库（取仓库根），哪些建不了 */
  async #scan(taskId: string): Promise<{ roots: Array<{ folder: string; root: string }>; skipped: Array<{ folder: string; reason: string }> }> {
    const row = this.deps.db.get<{ folders: string }>('SELECT folders FROM channels WHERE id = ?', taskId);
    let folders: string[] = [];
    try {
      folders = JSON.parse(row?.folders ?? '[]') as string[];
    } catch {
      folders = [];
    }
    const roots: Array<{ folder: string; root: string }> = [];
    const skipped: Array<{ folder: string; reason: string }> = [];
    const seen = new Set<string>();
    for (const folder of folders) {
      if (!fs.existsSync(folder)) {
        skipped.push({ folder, reason: '文件夹不存在' });
        continue;
      }
      const r = await runGit(['-C', folder, 'rev-parse', '--show-toplevel']);
      const top = r.code === 0 ? (r.out.trim().split(/\r?\n/).pop() ?? '') : '';
      if (!top) {
        skipped.push({ folder, reason: '不是 git 仓库（没有 .git），这个文件夹不做隔离副本' });
        continue;
      }
      const root = path.resolve(top);
      if (seen.has(root)) continue;
      seen.add(root);
      roots.push({ folder, root });
    }
    return { roots, skipped };
  }

  async #valid(wt: TaskWorktree): Promise<boolean> {
    if (!fs.existsSync(wt.path)) return false;
    const r = await runGit(['-C', wt.path, 'rev-parse', '--is-inside-work-tree']);
    return r.code === 0 && r.out.trim() === 'true';
  }

  #pathFor(taskId: string, repo: string): string {
    const safe = taskId.replace(/[^A-Za-z0-9_-]/g, '') || 'task';
    const hash = createHash('sha1').update(repo).digest('hex').slice(0, 6);
    const base = path.basename(repo).replace(/[^A-Za-z0-9._-]/g, '_') || 'repo';
    return path.join(this.deps.root, safe, `${base}-${hash}`);
  }

  #branchFor(taskId: string, repo: string): string {
    const safe = taskId.replace(/[^A-Za-z0-9_-]/g, '') || 'task';
    const hash = createHash('sha1').update(repo).digest('hex').slice(0, 6);
    return `botstudio/${safe}-${hash}`;
  }

  async #create(taskId: string, root: string): Promise<{ item?: TaskWorktree; error?: string }> {
    const wtPath = this.#pathFor(taskId, root);
    const branch = this.#branchFor(taskId, root);
    fs.mkdirSync(path.dirname(wtPath), { recursive: true });
    const build = async () => {
      // 分支已经在（删过副本又重建）：直接接上，不重置，之前的提交还在
      const exists = await runGit(['-C', root, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
      const args =
        exists.code === 0
          ? ['-C', root, 'worktree', 'add', wtPath, branch]
          : ['-C', root, 'worktree', 'add', '-b', branch, wtPath, 'HEAD'];
      return runGit(args);
    };
    let r = await build();
    if (r.code !== 0) {
      await runGit(['-C', root, 'worktree', 'prune']);
      if (fs.existsSync(wtPath)) {
        await runGit(['-C', root, 'worktree', 'remove', '--force', wtPath]);
        try {
          fs.rmSync(wtPath, { recursive: true, force: true });
        } catch {
          // 删不掉下面会报出来
        }
      }
      r = await build();
    }
    if (r.code !== 0) return { error: friendly(r.err, r.out) };
    const item: TaskWorktree = { taskId, repo: root, path: wtPath, branch, createdAt: new Date().toISOString() };
    this.deps.db.run(
      'INSERT OR REPLACE INTO task_worktrees (task_id, repo, path, branch, created_at) VALUES (?, ?, ?, ?, ?)',
      item.taskId, item.repo, item.path, item.branch, item.createdAt,
    );
    this.deps.log(`隔离副本已建：${wtPath}（分支 ${branch}）`);
    return { item };
  }

  // ===== 会话沙箱：没进任务的助手/Bot 用 =====

  /**
   * 未进任务的助手/Bot：给它一个跨轮复用的会话沙箱。
   * 不是每轮新建——那样下一轮就看不到上一轮改的文件，反而制造混乱。
   */
  static sessionKey(agentId: string): string {
    return `session-${agentId}`;
  }

  /** 建或复用；repo 必须是 git 仓库根，否则如实返回错误 */
  async ensureForAgent(agentId: string, raw: string): Promise<{ path?: string; error?: string }> {
    // 先花一次 git 确认是不是仓库、并归一到仓库根：不是仓库就立刻退出，
    // 别走到建副本那一步（那要连起好几个 git 子进程，Windows 上要一秒多）
    const top = await runGit(['-C', raw, 'rev-parse', '--show-toplevel'], undefined, 10_000);
    const repo = top.out.trim();
    if (top.code !== 0 || !repo) return { error: friendly(top.err, top.out) };
    const key = Worktrees.sessionKey(agentId);
    for (const r of this.#rows(key)) {
      if (r.repo === repo && (await this.#valid(r))) return { path: r.path };
      await this.#forget(r);
    }
    const made = await this.#create(key, repo);
    return made.error ? { error: made.error } : { path: made.item?.path };
  }

  diffForAgent(agentId: string): Promise<TaskDiff[]> {
    return this.diff(Worktrees.sessionKey(agentId));
  }

  async removeForAgent(agentId: string): Promise<void> {
    await this.remove(Worktrees.sessionKey(agentId));
  }

  /** 把会话沙箱的改动提交并合并回主仓库当前分支；合不了就如实报原因 */
  async mergeForAgent(agentId: string): Promise<{ ok: boolean; detail: string }> {
    const rows = this.#rows(Worktrees.sessionKey(agentId));
    if (!rows.length) return { ok: false, detail: '这个助手还没有会话沙箱' };
    const said: string[] = [];
    let ok = true;
    for (const r of rows) {
      const st = await runGit(['-C', r.path, 'status', '--porcelain']);
      if (st.out.trim()) {
        await runGit(['-C', r.path, 'add', '-A']);
        const c = await runGit(['-C', r.path, 'commit', '-m', 'botstudio: 会话沙箱改动']);
        if (c.code !== 0) {
          ok = false;
          said.push(`${path.basename(r.repo)}：提交失败（${firstLine(c.err || c.out)}）`);
          continue;
        }
      }
      const m = await runGit(['-C', r.repo, 'merge', '--no-edit', r.branch]);
      if (m.code === 0) said.push(`${path.basename(r.repo)}：已合并 ${r.branch}`);
      else {
        ok = false;
        said.push(`${path.basename(r.repo)}：合并失败（${firstLine(m.err || m.out)}）`);
      }
    }
    return { ok, detail: said.join('；') };
  }

  async #forget(wt: TaskWorktree): Promise<void> {
    await runGit(['-C', wt.repo, 'worktree', 'prune']);
    this.deps.db.run('DELETE FROM task_worktrees WHERE task_id = ? AND repo = ?', wt.taskId, wt.repo);
  }

  /** 未跟踪的新文件：也当改动看（否则新建的文件在 diff 里完全看不见） */
  async #untracked(wtPath: string, budget: { left: number }): Promise<DiffFile[]> {
    const r = await runGit(['-C', wtPath, 'ls-files', '--others', '--exclude-standard', '-z']);
    if (r.code !== 0) return [];
    const out: DiffFile[] = [];
    for (const rel of r.out.split('\0')) {
      const file = rel.trim();
      if (!file || budget.left <= 0) continue;
      const abs = path.join(wtPath, file);
      let st: fs.Stats;
      try {
        st = fs.statSync(abs);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      if (st.size > MAX_NEW_FILE_BYTES) {
        out.push({ path: file, status: 'binary', additions: 0, deletions: 0, hunks: [] });
        continue;
      }
      let text = '';
      try {
        const buf = fs.readFileSync(abs);
        if (buf.includes(0)) {
          out.push({ path: file, status: 'binary', additions: 0, deletions: 0, hunks: [] });
          continue;
        }
        text = buf.toString('utf8');
      } catch {
        continue;
      }
      const all = text.split(/\r?\n/);
      if (all.length > 0 && all[all.length - 1] === '') all.pop();
      const take = Math.min(all.length, MAX_NEW_FILE_LINES, budget.left);
      budget.left -= take;
      out.push({
        path: file,
        status: 'untracked',
        additions: all.length,
        deletions: 0,
        hunks: [
          {
            header: `@@ 新文件：共 ${all.length} 行 @@`,
            lines: all.slice(0, take).map((t, i) => ({ kind: 'add' as const, newLine: i + 1, text: t })),
          },
        ],
        truncated: take < all.length,
      });
    }
    return out;
  }
}

function toNote(r: NoteRow): DiffNote {
  return {
    id: r.id,
    taskId: r.task_id,
    repo: r.repo,
    file: r.file,
    side: r.side === 'old' ? 'old' : 'new',
    line: r.line,
    lineText: r.line_text,
    body: r.body,
    author: r.author,
    status: r.status === 'sent' ? 'sent' : 'open',
    createdAt: r.created_at,
  };
}
