// 通用 CLI 适配器：各家 agent CLI 的"一次性提问"模式。
// 只做三件事：查在不在（--version）、起一次非交互对话（<promptFlag> "..."）、把输出当回答。
// 参数按各家公开用法写；没有真机验证过的会在界面里标出来，不假装支持。
import { spawn, type ChildProcess } from 'node:child_process';
import { killTree, track } from '../procs.js';
import type { ProviderAdapter, ProviderCliSpec, ProviderEvent, ProviderHost, ProviderId, TurnInput } from '../../shared/types.js';
import { runToText } from './claudeStyleCli.js';
import { cliEnv } from './pathEnv.js';
import { withDiscipline } from '../agentRules.js';

export interface PlainSpec extends ProviderCliSpec {
  id: ProviderId;
  displayName: string;
}

export class PlainCliProvider implements ProviderAdapter {
  readonly id: ProviderId;
  private readonly procs = new Map<string, ChildProcess>();

  constructor(private readonly spec: PlainSpec) {
    this.id = spec.id;
  }

  async probe(): Promise<{ available: boolean; reason?: string }> {
    // shell:true 才能解析 Windows 上的 .cmd/.bat
    const r = await runToText(this.spec.command, this.spec.versionArgs, 6_000, undefined, true);
    if (r.ok && (r.out.trim() || r.err.trim())) return { available: true };
    const missing = r.code !== 0 && !r.out.trim();
    return {
      available: false,
      reason: missing ? `命令 ${this.spec.command} 不在 PATH 里（还没装）` : (r.err || r.out).trim().slice(0, 160) || '启动失败',
    };
  }

  async status() {
    const r = await runToText(this.spec.command, this.spec.versionArgs, 6_000, undefined, true);
    const text = (r.out || r.err).trim();
    const version = text.split(/\r?\n/)[0]?.slice(0, 80);
    return {
      login: 'unknown' as const,
      detail: '登录状态要在该 CLI 里确认（命令行没有统一的查询方式）',
      version,
      models: [],
      modelsReason: '模型列表由该 CLI 自己管理，这里不猜',
    };
  }

  async runTurn(input: TurnInput, _host: ProviderHost, onEvent: (e: ProviderEvent) => void) {
    if (this.spec.noRun) throw new Error(`${this.spec.displayName} 目前只做了安装/登录登记，运行还没接入（不想给你一个假装能用的按钮）`);
    const args = [...(this.spec.extraArgs ?? []), this.spec.promptFlag, withDiscipline(input.agent.instructions ? `${input.agent.instructions}\n\n${input.text}` : input.text, input.text)];
    if (this.spec.modelFlag && input.agent.model) args.push(this.spec.modelFlag, input.agent.model);

    return new Promise<{ answer: string; sessionId?: string; interrupted?: boolean }>((resolve, reject) => {
      const child = track(spawn(this.spec.command, args, {
        cwd: input.agent.workspacePath,
        shell: true,
        windowsHide: true,
        env: cliEnv({ CI: '1' }),
        stdio: ['ignore', 'pipe', 'pipe'],
      }));
      this.procs.set(input.threadId, child);
      let out = '';
      let err = '';
      let settled = false;
      const settle = (fn: () => void) => { if (!settled) { settled = true; this.procs.delete(input.threadId); fn(); } };
      const onAbort = () => child.kill();
      input.signal.addEventListener('abort', onAbort, { once: true });

      child.stdout!.on('data', (d: Buffer) => (out += d.toString('utf8')));
      child.stderr!.on('data', (d: Buffer) => (err += d.toString('utf8')));
      child.on('error', (e) => settle(() => reject(new Error(`无法启动 ${this.spec.command}：${e.message}`))));
      child.on('close', (code) => settle(() => {
        input.signal.removeEventListener('abort', onAbort);
        const text = out.trim();
        if (input.signal.aborted) return resolve({ answer: text || '（被中断）', interrupted: true });
        if (/not logged in|please log ?in|authentication required|未登录/i.test(`${err}\n${out}`)) {
          return reject(new Error(this.spec.loginHint));
        }
        if (code !== 0 && !text) return reject(new Error(`${this.spec.command} 退出码 ${code}：${err.slice(0, 300) || '无错误输出'}`));
        if (!text) return reject(new Error(`${this.spec.command} 没有返回内容`));
        onEvent({ type: 'text-delta', delta: text });
        resolve({ answer: text });
      }));
    });
  }

  interrupt(threadId: string) {
    killTree(this.procs.get(threadId));
  }
}