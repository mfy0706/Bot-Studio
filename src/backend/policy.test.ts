// 权限策略测试：三档的行为、中途改档是否立刻生效、"发布/推送"的判定不能误伤普通命令。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Policy } from './policy.js';
import { isOwnerOnlyCommand } from './providers/direct.js';
import type { AgentConfig } from '../shared/types.js';

function agent(access: AgentConfig['access']): AgentConfig {
  return {
    id: 'a1',
    name: '测试',
    provider: 'direct',
    model: 'm',
    access,
    workspacePath: path.resolve('/tmp/ws'),
    additionalFolders: [],
  } as unknown as AgentConfig;
}

test('全权档：命令和写文件都自动批准，不再问', () => {
  const p = new Policy(agent('full'), path.resolve('/tmp/shared'));
  assert.equal(p.checkCommand('npm run build').approval, 'auto');
  assert.equal(p.checkWrite(path.resolve('/tmp/other/x.txt')).approval, 'auto');
});

test('询问档：命令和写文件都要批', () => {
  const p = new Policy(agent('ask'), path.resolve('/tmp/shared'));
  assert.equal(p.checkCommand('npm run build').approval, 'ask');
  assert.equal(p.checkWrite(path.resolve('/tmp/ws/a.txt')).approval, 'ask');
});

test('仅工作区：只读命令放行，越界写入要批', () => {
  const p = new Policy(agent('workspace'), path.resolve('/tmp/shared'));
  assert.equal(p.checkCommand('git status').approval, 'none');
  assert.equal(p.checkCommand('npm run build').approval, 'ask');
  assert.equal(p.checkWrite(path.resolve('/tmp/ws/a.txt')).approval, 'none');
  assert.equal(p.checkWrite(path.resolve('/tmp/other/a.txt')).approval, 'ask');
});

test('中途把档位改成全权，同一个 Policy 后续动作立刻按新档位走', () => {
  let level: AgentConfig['access'] = 'ask';
  const p = new Policy(agent('ask'), path.resolve('/tmp/shared'), () => level);
  assert.equal(p.checkCommand('npm run build').approval, 'ask');
  level = 'full';
  assert.equal(p.level, 'full');
  assert.equal(p.checkCommand('npm run build').approval, 'auto');
});

test('发布判定只认真正的对外动作，别把 release/deploy 这种词当发布', () => {
  for (const cmd of ['git push origin main', 'npm publish', 'docker push repo/img', 'npx electron-builder --publish always', 'gh release create v0.1.8', 'vercel deploy --prod']) {
    assert.equal(isOwnerOnlyCommand(cmd), true, `应判为发布：${cmd}`);
  }
  for (const cmd of ['dir release', 'git commit -m "release 0.1.7"', 'npm run dist', 'ls deploy', 'node scripts/verify-market.ts']) {
    assert.equal(isOwnerOnlyCommand(cmd), false, `不该判为发布：${cmd}`);
  }
});
