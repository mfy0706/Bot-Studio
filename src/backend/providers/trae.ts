// Trae 驱动，两种情况：
//  1) 装了官方 TRAE CLI（traecli，独立于 IDE）→ 用它的 -p 非交互模式（官方文档：-p/--print、--allowed-tool、--resume、-y/--yolo、--cd、login status）。
//  2) 只有 Trae CN IDE → 自带的 trae-cn 只是 VS Code 编辑器命令行，没有 agent 入口，如实说明。
// 注意：本机尚未安装 traecli，-p 的输出按"纯文本"处理（未在真实命令上验证）；装好后以 probe/status 结果为准。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { killTree, track } from '../procs.js';
import { CORE_DISCIPLINE } from '../agentRules.js';
import type { ProviderAdapter, ProviderEvent, ProviderHost, ProviderId, TurnInput } from '../../shared/types.js';
import { findTrae, findTraeCliExe, TRAE_CLI_INSTALL_HINT } from './detect.js';

function run(exe: string, args: string[], cwd: string, timeoutMs: number): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const c = track(spawn(exe, args, { cwd, shell: /\.cmd$/i.test(exe), windowsHide: true, env: { ...process.env, CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] }));
    let out = '';
    let err = '';
    const t = setTimeout(() => c.kill(), timeoutMs);
    c.stdout?.on('data', (d) => (out += d.toString()));
    c.stderr?.on('data', (d) => (err += d.toString()));
    c.on('error', (e) => { clearTimeout(t); err += e.message; resolve({ code: null, out, err }); });
    c.on('close', (code) => { clearTimeout(t); resolve({ code, out, err }); });
  });
}

export class TraeProvider implements ProviderAdapter {
  readonly id: ProviderId = 'trae';
  private readonly procs = new Map<string, ChildProcess>();

  async probe(): Promise<{ available: boolean; reason?: string }> {
    const exe = findTraeCliExe();
    if (exe) {
      const v = await run(exe, ['--version'], os_home(), 15_000);
      return v.code === 0 && v.out.trim() ? { available: true } : { available: false, reason: `traecli 已找到但启动失败：${(v.err || v.out).trim().slice(0, 160)}` };
    }
    const ide = findTrae();
    if (!ide) return { available: false, reason: '未安装（需要官方 TRAE CLI）' };
    const hasIdeCli = fs.existsSync(path.join(ide, 'bin', 'trae-cn.cmd'));
    // IDE 的登录态在 .trae-cn 里，但那是 IDE 自己的凭据，IDE 也不带可编程 CLI
    const ideLoggedIn = fs.existsSync(path.join(os_home(), '.trae-cn', 'trae-jwt-token'));
    return {
      available: false,
      reason: ideLoggedIn
        ? `Trae IDE 已登录，但它不带可编程 CLI，跑助手要另装官方 TRAE CLI（点上面的安装）. IDE 在 ${ide}`
        : `需要另装官方 TRAE CLI（IDE 自带的 ${hasIdeCli ? 'trae-cn' : ''} 只能编辑）. IDE 在 ${ide}`,
    };
  }

  async status(): Promise<{ login: 'ok' | 'required' | 'unknown'; detail?: string; version?: string }> {
    const exe = findTraeCliExe();
    if (!exe) {
      const ide = findTrae();
      let version: string | undefined;
      try {
        version = (JSON.parse(fs.readFileSync(path.join(ide!, 'resources', 'app', 'product.json'), 'utf8')) as { version?: string }).version;
      } catch {
        // 读不到就不显示
      }
      return { login: 'unknown', detail: '未安装 TRAE CLI；IDE 的 agent 只能在其界面里用', version };
    }
    const v = await run(exe, ['--version'], os_home(), 15_000);
    const s = await run(exe, ['login', 'status'], os_home(), 20_000);
    const text = `${s.out}\n${s.err}`;
    // --version 会打好几行（版本 + installation 渠道），只取第一行的版本号
    const version = v.out.match(/\d+\.\d+\.\d+/)?.[0] ?? v.out.trim().split(/\r?\n/)[0];
    if (/not logged|未登录|login required|please login/i.test(text) || s.code !== 0) return { login: 'required', detail: '在终端执行 traecli login', version };
    return { login: 'ok', detail: text.trim().split(/\r?\n/)[0].slice(0, 120) || '已登录', version };
  }

  async runTurn(input: TurnInput, _host: ProviderHost, onEvent: (e: ProviderEvent) => void) {
    const exe = findTraeCliExe();
    if (!exe) throw new Error(TRAE_CLI_INSTALL_HINT);
    // 这一版（0.219.0）的 -p 是 --profile（配置档），不再是"打印模式"，实测会报 invalid value。
    // 非交互入口是 `exec`：exec "<提示词>" --json（JSONL 事件）+ -o（把最后一条回答写到文件，兜底用）。
    const cwd = input.cwd ?? input.agent.workspacePath;
    const full = input.agent.access === 'full';
    const lastFile = path.join(os.tmpdir(), `traecli-last-${input.turnId}.txt`);
    try {
      fs.rmSync(lastFile, { force: true });
    } catch {
      // 删不掉就覆盖写，不影响
    }
    const args = ['exec', promptOf(input), '--json', '-o', lastFile, '--cd', cwd, '--skip-git-repo-check', '--color', 'never'];
    if (input.agent.model) args.push('-m', input.agent.model);
    // 全权档按老语义跳过确认；其他档用 auto（工作区可写 + 需要审批的走自动审）。
    // 实测两个坑：exec 不收 permission-mode=default；--sandbox 与 --permission-mode 不能同时给。
    if (full) args.push('-y');
    else args.push('--permission-mode', 'auto');
    return new Promise<{ answer: string; interrupted?: boolean }>((resolve, reject) => {
      const child = track(spawn(exe, args, { cwd, shell: /\.cmd$/i.test(exe), windowsHide: true, env: { ...process.env, CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] }));
      this.procs.set(input.threadId, child);
      let buf = '';
      let raw = '';
      let err = '';
      let seen = '';
      const onAbort = () => child.kill();
      input.signal.addEventListener('abort', onAbort, { once: true });
      child.stdout!.on('data', (d: Buffer) => {
        buf += d.toString('utf8');
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          let obj: Record<string, unknown>;
          try {
            obj = JSON.parse(line) as Record<string, unknown>;
          } catch {
            raw += `${line}\n`;
            continue;
          }
          // 事件格式不同版本会变：只认"整段文本比上次长"的情况，认不出就等 -o 文件兜底，绝不重复吐字
          const text = pickText(obj);
          if (text && text.length > seen.length && text.startsWith(seen)) {
            onEvent({ type: 'text-delta', delta: text.slice(seen.length) });
            seen = text;
          }
        }
      });
      child.stderr!.on('data', (d: Buffer) => (err += d.toString('utf8')));
      child.on('error', (e) => { this.procs.delete(input.threadId); reject(new Error(`无法启动 ${exe}：${e.message}`)); });
      child.on('close', (code) => {
        this.procs.delete(input.threadId);
        input.signal.removeEventListener('abort', onAbort);
        let fromFile = '';
        try {
          fromFile = fs.readFileSync(lastFile, 'utf8').trim();
        } catch {
          // 没写文件就用流里收到的
        }
        try {
          fs.rmSync(lastFile, { force: true });
        } catch {
          // 忽略
        }
        const answer = (fromFile || seen || raw.trim()).trim();
        if (input.signal.aborted) return resolve({ answer: answer || '（被中断）', interrupted: true });
        if (/not logged|login required|未登录|please login/i.test(`${err}\n${raw}`) && !answer) {
          return reject(new Error('TRAE CLI 未登录：点「去登录」（或终端执行 traecli login），登录后回来点「探测」'));
        }
        if (code !== 0 && !answer) return reject(new Error(`traecli 退出码 ${code}：${(err || raw).trim().slice(0, 300) || '无错误输出'}`));
        resolve({ answer: answer || '（没有返回文字）' });
      });
    });
  }

  interrupt(threadId: string) {
    killTree(this.procs.get(threadId));
  }
}

const os_home = () => process.env.USERPROFILE || process.env.HOME || '.';

/** 这版 CLI 不认 --resume 接历史（要自己 exec resume），所以把最近几轮拼进提示词，别让它每轮失忆 */
function promptOf(input: TurnInput): string {
  const hist = input.history
    .slice(-12)
    .map((h) => `${h.role === 'user' ? '老板' : '你'}：${h.text.slice(0, 1_200)}`)
    .filter((s) => s.trim().length > 3);
  const body = hist.length === 0 ? input.text : [`【之前的对话（节选）】`, ...hist, '', '【这次要做的】', input.text].join('\n');
  const role = input.agent.instructions?.trim() ? `${input.agent.instructions.trim()}\n\n` : '';
  return `${CORE_DISCIPLINE}\n\n${role}${body}`;
}

/** 从 JSONL 事件里尽量捞出"当前完整回答"；认不出就返回 undefined，由 -o 文件兜底 */
function pickText(o: Record<string, unknown>): string | undefined {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
  const item = (o.item ?? o.msg) as Record<string, unknown> | undefined;
  const message = o.message as Record<string, unknown> | string | undefined;
  const msg = typeof message === 'object' && message !== null ? (message as Record<string, unknown>) : undefined;
  const firstPart = Array.isArray(item?.content) ? (item.content[0] as Record<string, unknown> | undefined) : undefined;
  return (
    str(o.text) ??
    str(o.delta) ??
    str(item?.text) ??
    str(msg?.text) ??
    str(firstPart?.text) ??
    str(o.output_text) ??
    (typeof message === 'string' ? str(message) : undefined)
  );
}
