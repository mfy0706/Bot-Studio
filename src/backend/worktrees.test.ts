// 隔离副本测试：真跑 git worktree add / diff / remove（用临时仓库，不碰项目自己的 git）。
// 覆盖：建副本、复用不重建、改动解析（改一行 + 新建文件）、批注回传文本、删副本、非 git 文件夹如实跳过。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openDb } from './db.js';
import { Worktrees, parsePatch } from './worktrees.js';

function makeRepo(dir: string): string {
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const git = (args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'test']);
  git(['config', 'core.autocrlf', 'false']);
  fs.writeFileSync(path.join(repo, 'app.ts'), 'const a = 1;\nconst b = 2;\n');
  git(['add', '.']);
  git(['commit', '-qm', 'init']);
  return repo;
}

function setup(folders: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'botstudio-worktree-'));
  const db = openDb(path.join(dir, 'data'));
  const taskId = 'ch-test-0001';
  const at = new Date().toISOString();
  db.run(
    `INSERT INTO channels (id, name, title, description, instructions, lead_agent_id, folders, browser, keep_memory, summary, archived, created_at, updated_at)
     VALUES (?, '测试任务', NULL, NULL, NULL, NULL, ?, '{"kind":"members"}', 0, NULL, 0, ?, ?)`,
    taskId, JSON.stringify(folders), at, at,
  );
  const wt = new Worktrees({ db, root: path.join(dir, 'data', 'worktrees'), log: () => {} });
  return { dir, db, taskId, wt };
}

test('隔离副本：建 → 复用 → 解析改动 → 批注回传 → 删除，主仓库不动', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'botstudio-worktree-src-'));
  const repo = makeRepo(dir);
  const { taskId, wt } = setup([repo]);

  const first = await wt.ensure(taskId);
  assert.equal(first.skipped.length, 0);
  const one = first.items[0];
  assert.ok(one, '应该建出副本');
  assert.ok(fs.existsSync(one.path), '副本目录要真的存在');
  assert.match(one.branch, /^botstudio\//);

  // 第二次不能重建（分支和目录都复用）
  const second = await wt.ensure(taskId);
  assert.equal(second.items[0]?.path, one.path);
  assert.equal(second.items[0]?.branch, one.branch);

  // 在副本里改一行、加一行、新建一个文件
  fs.writeFileSync(path.join(one.path, 'app.ts'), 'const a = 42;\nconst b = 2;\nconst c = 3;\n');
  fs.writeFileSync(path.join(one.path, 'new.md'), '# 新文件\n');
  const diffs = await wt.diff(taskId);
  assert.equal(diffs.length, 1);
  const files = diffs[0]!.files;
  assert.deepEqual(files.map((f) => `${f.status}:${f.path}`), ['modified:app.ts', 'untracked:new.md']);
  assert.equal(diffs[0]!.additions, 3);
  assert.equal(diffs[0]!.deletions, 1);
  const added = files[0]!.hunks[0]!.lines.filter((l) => l.kind === 'add');
  assert.equal(added[0]?.newLine, 1, '新增行的新文件行号要对得上');
  assert.equal(added[0]?.text, 'const a = 42;');

  // 批注 → 回传文本带文件行号、当前行、批注正文
  wt.addNote({ taskId, repo: one.repo, file: 'app.ts', side: 'new', line: 1, lineText: 'const a = 42;', body: '不要写死 42' });
  const composed = wt.compose(taskId, '测试任务');
  assert.ok(composed);
  assert.match(composed.text, /app\.ts:1/);
  assert.match(composed.text, /不要写死 42/);
  assert.match(composed.text, /主仓库/);
  wt.markSent(composed.ids);
  assert.equal(wt.notes(taskId)[0]?.status, 'sent');
  assert.equal(wt.compose(taskId, '测试任务'), null, '回传过的批注不该再发一次');

  // 删副本：目录消失，主仓库内容没被改过
  const after = await wt.remove(taskId);
  assert.deepEqual(after.items, []);
  assert.equal(fs.existsSync(one.path), false);
  assert.equal(fs.readFileSync(path.join(repo, 'app.ts'), 'utf8').replace(/\r/g, ''), 'const a = 1;\nconst b = 2;\n');
});

test('隔离副本：不是 git 仓库的文件夹如实跳过，不假装成功', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'botstudio-worktree-plain-'));
  const plain = path.join(dir, 'plain');
  fs.mkdirSync(plain, { recursive: true });
  const { taskId, wt } = setup([plain]);
  const st = await wt.ensure(taskId);
  assert.deepEqual(st.items, []);
  assert.match(st.skipped[0]?.reason ?? '', /不是 git 仓库/);
});

test('diff 解析：rename / 删除 / 二进制 / 行号', () => {
  const patch = [
    'diff --git a/old.ts b/new.ts',
    'similarity index 90%',
    'rename from old.ts',
    'rename to new.ts',
    '--- a/old.ts',
    '+++ b/new.ts',
    '@@ -1,2 +1,3 @@',
    ' keep',
    '-gone',
    '+fresh',
    '+extra',
    ' tail',
    'diff --git a/rm.ts b/rm.ts',
    'deleted file mode 100644',
    '--- a/rm.ts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-bye',
    'diff --git a/img.png b/img.png',
    'Binary files a/img.png and b/img.png differ',
  ].join('\n');
  const files = parsePatch(patch, { left: 1000 });
  assert.deepEqual(files.map((f) => `${f.status}:${f.path}`), ['renamed:new.ts', 'deleted:rm.ts', 'binary:img.png']);
  const lines = files[0]!.hunks[0]!.lines;
  assert.equal(lines.find((l) => l.kind === 'del')?.oldLine, 2);
  assert.deepEqual(lines.filter((l) => l.kind === 'add').map((l) => l.newLine), [2, 3]);
  assert.equal(files[0]!.additions, 2);
  assert.equal(files[0]!.deletions, 1);
});
