// Claude Code 风格 CLI 的共用适配器：`-p` 非交互 + `--output-format stream-json`，按行解析 JSON。
// 适用于：Claude Code、WorkBuddy 内置的 CodeBuddy CLI、千问办公内置的 Qoder CLI（参数体系一致，均已用 --help 核实）。
// 权限：非"全权"的 agent 只开放只读工具（Read/Grep/Glob/LS），避免绕过授权层；全权用 --dangerously-skip-permissions。
import { spawn, type ChildProcess } from 'node:child_process';
import { killTree, track } from '../procs.js';
import fs from 'node:fs';
import path from 'node:path';
import type { ProviderAdapter, ProviderEvent, ProviderHost, ProviderId, TurnInput } from '../../shared/types.js';
import { cliEnv } from './pathEnv.js';
import { withDiscipline } from '../agentRules.js';

export interface CliSpec {
  id: ProviderId;
  /** 启动命令与前置参数（node 脚本之类），后面拼运行参数 */
  command: () => { cmd: string; pre: string[]; shell?: boolean } | null;
  /** 探测登录/模型：返回 login 状态、模型列表；force = 老板手点探测，绕过缓存 */
  statusProbe: (force?: boolean) => Promise<{ login: 'ok' | 'required' | 'unknown'; detail?: string; models?: Array<{ id: string; label?: string }>; modelsReason?: string; version?: string }>;
  /** 登录方式提示（给老板看） */
  loginHint: string;
  /** 浏览器 MCP 配置文件的路径（支持 --mcp-config 的 CLI 才会用上）；按助手给不同文件，好让它用自己那一页浏览器 */
  mcpConfig?: (agentId?: string) => string | null;
}

export function runToText(cmd: string, args: string[], timeoutMs: number, cwd?: string, shell = false): Promise<{ ok: boolean; out: string; err: string; code: number | null }> {
  return new Promise((resolve) => {
    const c = track(spawn(cmd, args, { shell, windowsHide: true, cwd, env: cliEnv(), stdio: ['ignore', 'pipe', 'pipe'] }));
    let out = '';
    let err = '';
    let done = false;
    const fin = (code: number | null) => { if (done) return; done = true; resolve({ ok: code === 0, out, err, code }); };
    const t = setTimeout(() => { c.kill(); fin(null); out += '\n（探测超时）'; }, timeoutMs);
    c.stdout?.on('data', (d) => (out += d.toString()));
    c.stderr?.on('data', (d) => (err += d.toString()));
    c.on('error', (e) => { clearTimeout(t); err += e.message; fin(null); });
    c.on('close', (code) => { clearTimeout(t); fin(code); });
  });
}

export class ClaudeStyleCliProvider implements ProviderAdapter {
  readonly id: ProviderId;
  private readonly procs = new Map<string, ChildProcess>();
  /** 这个 CLI 认不认 --mcp-config（用 --help 实测一次，之后缓存） */
  private mcpSupport: boolean | null = null;
  constructor(readonly spec: CliSpec) {
    this.id = spec.id;
  }

  async #supportsMcp(): Promise<boolean> {
    if (this.mcpSupport !== null) return this.mcpSupport;
    if (!this.spec.mcpConfig) return (this.mcpSupport = false);
    const c = this.spec.command();
    if (!c) return (this.mcpSupport = false);
    const r = await runToText(c.cmd, [...c.pre, '--help'], 8_000, undefined, c.shell ?? false);
    this.mcpSupport = /--mcp-config/.test(`${r.out}${r.err}`);
    return this.mcpSupport;
  }

  async probe(): Promise<{ available: boolean; reason?: string }> {
    const c = this.spec.command();
    if (!c) return { available: false, reason: '本机没找到这个程序（可在设置里用环境变量指定路径）' };
    const r = await this.#versionProbe(c);
    // 已经打出「1.1.75」这种版本号就算装好了，不等进程自然退出（有的 CLI 要 10 秒才退）
    if (r.out.trim() && /\d+\.\d+/.test(r.out)) return { available: true };
    if (r.ok && r.out.trim()) return { available: true };
    // 区分"没这个文件"和"文件在但启动失败"：后者不是没装，别让老板去重装
    // shell 类型（claude 这类走 cmd 的）用 where 判断更准，也能避免把 cmd 的 GBK 报错当乱码显示
    let fileExists: boolean;
    if (c.shell) {
      const base = path.basename(c.cmd).replace(/\.(cmd|bat|exe)$/i, '');
      const w = await runToText('where', [base], 6_000, undefined, false);
      fileExists = Boolean(w.ok && w.out.trim());
      if (!fileExists) return { available: false, reason: `命令 ${base} 不在 PATH 里（还没装）` };
    } else {
      fileExists = fs.existsSync(c.cmd);
    }
    if (!fileExists) return { available: false, reason: `命令 ${path.basename(c.cmd)} 不在 PATH 里（还没装）` };
    const detail = (r.err.trim() || r.out.trim()).slice(0, 160);
    return { available: false, reason: `程序在，但启动失败（退出码 ${String(r.code)}）${detail ? `：${detail}` : ''}` };
  }

  /** 查版本：一看到版本号就返回，不再等进程退出（qoderclicn 退出要 11 秒） */
  #versionProbe(c: { cmd: string; pre: string[]; shell?: boolean }): Promise<{ ok: boolean; out: string; err: string; code: number | null }> {
    return new Promise((resolve) => {
      const child = track(spawn(c.cmd, [...c.pre, '--version'], {
        shell: c.shell ?? false,
        windowsHide: true,
        env: cliEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      }));
      let out = '';
      let err = '';
      let done = false;
      const finish = (code: number | null) => {
        if (done) return;
        done = true;
        clearTimeout(hardTimer);
        try { child.kill(); } catch { /* 已经退了 */ }
        resolve({ ok: code === 0 || out.trim().length > 0, out, err, code });
      };
      const hardTimer = setTimeout(() => finish(null), 12_000);
      child.stdout?.on('data', (d: Buffer) => {
        out += d.toString('utf8');
        if (/\d+\.\d+\.\d+/.test(out)) setTimeout(() => finish(0), 150);
      });
      child.stderr?.on('data', (d: Buffer) => (err += d.toString('utf8')));
      child.on('error', (e) => {
        err += e.message;
        finish(null);
      });
      child.on('close', (code) => finish(code));
    });
  }

  status(force = false) {
    return this.spec.statusProbe(force);
  }

  async runTurn(input: TurnInput, _host: ProviderHost, onEvent: (e: ProviderEvent) => void) {
    const c = this.spec.command();
    if (!c) throw new Error('本机没找到这个程序');
    const full = input.agent.access === 'full';
    const args = [...c.pre, '-p', input.text, '--output-format', 'stream-json', '--verbose'];
    // 能挂浏览器工具的挂上（CLI 不认这个参数就不加，不影响原有能力）
    if (await this.#supportsMcp()) {
      const cfg = this.spec.mcpConfig?.(input.agent.id);
      if (cfg) args.push('--mcp-config', cfg);
    }
    if (input.resumeSessionId) args.push('--resume', input.resumeSessionId);
    if (input.agent.model) args.push('--model', input.agent.model);
    // 铁律和角色一起塞进系统提示（铁律在前，截断也不会丢）
    args.push('--append-system-prompt', withDiscipline(input.agent.instructions, `你是「${input.agent.name}」，按老板的要求做事。`).slice(0, 12_000));
    if (full) args.push('--dangerously-skip-permissions');
    else args.push('--tools', 'Read,Grep,Glob,LS');
    if (this.spec.id === 'workbuddy') args.push('--max-turns', '40');

    return new Promise<{ answer: string; sessionId?: string; interrupted?: boolean }>((resolve, reject) => {
      const child = track(spawn(c.cmd, args, { cwd: input.agent.workspacePath, shell: c.shell ?? false, windowsHide: true, env: cliEnv({ CI: '1' }), stdio: ['ignore', 'pipe', 'pipe'] }));
      this.procs.set(input.threadId, child);
      let buf = '';
      let raw = '';
      let stderr = '';
      let answer = '';
      let sawJson = false;
      let sessionId = input.resumeSessionId;
      let settled = false;
      const settle = (fn: () => void) => { if (!settled) { settled = true; this.procs.delete(input.threadId); fn(); } };
      const onAbort = () => child.kill();
      input.signal.addEventListener('abort', onAbort, { once: true });

      child.stdout!.on('data', (d: Buffer) => {
        buf += d.toString('utf8');
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          let evt: Record<string, unknown>;
          try { evt = JSON.parse(line) as Record<string, unknown>; } catch { raw += `${line}\n`; continue; }
          sawJson = true;
          const type = String(evt.type ?? '');
          if (evt.session_id) sessionId = String(evt.session_id);
          if (type === 'system' && evt.session_id) onEvent({ type: 'session', sessionId: sessionId! });
          const msg = evt.message as { content?: Array<Record<string, unknown>> } | undefined;
          if (type === 'assistant') {
            for (const part of msg?.content ?? []) {
              if (part.type === 'text' && typeof part.text === 'string') {
                answer = part.text;
                onEvent({ type: 'text-delta', delta: part.text });
              } else if (part.type === 'tool_use') {
                onEvent({ type: 'tool-started', toolCallId: String(part.id ?? ''), name: String(part.name ?? ''), summary: JSON.stringify(part.input ?? {}).slice(0, 160) });
              }
            }
          } else if (type === 'user') {
            for (const part of msg?.content ?? []) {
              if (part.type === 'tool_result') {
                const content = typeof part.content === 'string' ? part.content : JSON.stringify(part.content ?? '');
                onEvent({ type: 'tool-completed', toolCallId: String(part.tool_use_id ?? ''), ok: !part.is_error, summary: content.slice(0, 160) });
              }
            }
          } else if (type === 'result') {
            if (typeof evt.result === 'string' && evt.result) answer = evt.result;
            if (evt.session_id) sessionId = String(evt.session_id);
            const u = evt.usage as { input_tokens?: number; output_tokens?: number } | undefined;
            if (u) onEvent({ type: 'usage', inputTokens: Number(u.input_tokens ?? 0), outputTokens: Number(u.output_tokens ?? 0) });
          }
        }
      });
      child.stderr!.on('data', (d: Buffer) => (stderr += d.toString('utf8')));
      child.on('error', (e) => settle(() => reject(new Error(`无法启动 ${c.cmd}：${e.message}`))));
      child.on('close', (code) => settle(() => {
        input.signal.removeEventListener('abort', onAbort);
        const text = (answer || (sawJson ? '' : raw.trim()) || '').trim();
        if (input.signal.aborted) return resolve({ answer: text || '（被中断）', sessionId, interrupted: true });
        const authErr = /Authentication required|Not logged in|please use \/login|Run `[^`]+ login`/i.test(`${stderr}\n${raw}\n${buf}`);
        if (authErr) return reject(new Error(`${this.spec.loginHint}`));
        if (code !== 0 && !text) return reject(new Error(`${c.cmd} 退出码 ${code}：${stderr.slice(0, 300) || raw.slice(0, 300) || '无错误输出'}`));
        resolve({ answer: text || '（没有返回文字）', sessionId });
      }));
    });
  }

  interrupt(threadId: string) {
    killTree(this.procs.get(threadId));
  }
}

export type { ProviderHost };
