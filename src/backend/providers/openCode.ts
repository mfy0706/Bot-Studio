// OpenCode 适配器：用其非交互命令 `opencode run "<消息>" --format json`。
// 已核实的事实：该模式会在它自己的会话里自动批准所有权限；登录 `opencode auth list`；模型 `opencode models`。
// 因此：只有「全权」档位的 agent 允许用它；其它档位直接报错，不绕过授权层。
// 注意：本机未安装 opencode，未在真实命令上验证；JSON 输出的逐行形状按"容错解析"处理。
import { spawn, type ChildProcess } from 'node:child_process';
import { killTree, track } from '../procs.js';
import { withDiscipline } from '../agentRules.js';
import type { ProviderAdapter, ProviderEvent, ProviderHost, ProviderId, TurnInput } from '../../shared/types.js';

const CMD = process.env.BOT_OPENCODE_CMD || 'opencode';

async function runOnce(args: string[], timeoutMs = 8_000): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    const c = track(spawn(CMD, args, { shell: true, windowsHide: true }));
    let out = '';
    let err = '';
    const t = setTimeout(() => { c.kill(); resolve({ ok: false, out, err }); }, timeoutMs);
    c.stdout?.on('data', (d) => (out += d.toString()));
    c.stderr?.on('data', (d) => (err += d.toString()));
    c.on('error', (e) => { clearTimeout(t); resolve({ ok: false, out, err: e.message }); });
    c.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, out, err }); });
  });
}

export class OpenCodeProvider implements ProviderAdapter {
  readonly id: ProviderId = 'opencode';
  private readonly procs = new Map<string, ChildProcess>();

  async probe(): Promise<{ available: boolean; reason?: string }> {
    const r = await runOnce(['--version']);
    return r.ok ? { available: true } : { available: false, reason: `命令行 ${CMD} 不在 PATH 里` };
  }

  async version(): Promise<string | undefined> {
    const r = await runOnce(['--version']);
    return r.ok ? r.out.trim().split(/\r?\n/).pop() : undefined;
  }

  async loginStatus(): Promise<{ login: 'ok' | 'required' | 'unknown'; detail?: string }> {
    const r = await runOnce(['auth', 'list']);
    if (!r.ok) return { login: 'unknown', detail: (r.err || r.out).trim().slice(0, 120) || 'auth list 无输出' };
    const providers = r.out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^(-+|Provider)/i.test(l));
    return providers.length ? { login: 'ok', detail: `已配置：${providers.slice(0, 6).join('、')}` } : { login: 'required', detail: '还没有配置任何提供商' };
  }

  async models(): Promise<Array<{ id: string; label?: string }>> {
    const r = await runOnce(['models'], 15_000);
    if (!r.ok) throw new Error((r.err || r.out).trim().slice(0, 160) || 'models 无输出');
    return r.out.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[a-z0-9_-]+\/[^\s]+$/i.test(l)).map((id) => ({ id }));
  }

  async status(): Promise<{ login: 'ok' | 'required' | 'unknown'; detail?: string; version?: string; models?: Array<{ id: string }>; modelsReason?: string }> {
    const out = { ...(await this.loginStatus()), version: await this.version(), models: [] as Array<{ id: string }>, modelsReason: undefined as string | undefined };
    try {
      out.models = await this.models();
    } catch (e) {
      out.modelsReason = `opencode models 失败：${(e as Error).message.slice(0, 120)}`;
    }
    return out;
  }

  async runTurn(input: TurnInput, _host: ProviderHost, onEvent: (e: ProviderEvent) => void) {
    if (input.agent.access !== 'full') {
      throw new Error('OpenCode 的非交互模式会自动批准它自己的所有权限，只允许「全权」档位的队友使用');
    }
    const args = ['run', withDiscipline(input.agent.instructions ? `${input.agent.instructions}\n\n${input.text}` : input.text, input.text)];
    if (input.agent.model) args.push('--model', input.agent.model);
    args.push('--format', 'json');
    if (input.resumeSessionId) args.push('--session', input.resumeSessionId);

    return new Promise<{ answer: string; sessionId?: string; interrupted?: boolean }>((resolve, reject) => {
      const child = track(spawn(CMD, args, { cwd: input.agent.workspacePath, shell: true, windowsHide: true, env: { ...process.env, CI: '1' } }));
      this.procs.set(input.threadId, child);
      let buf = '';
      let stderr = '';
      const texts: string[] = [];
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
          try { evt = JSON.parse(line) as Record<string, unknown>; } catch { texts.push(line); continue; }
          const type = String(evt.type ?? '');
          if (type === 'session' || evt.sessionID) sessionId = String(evt.sessionID ?? evt.sessionId ?? sessionId);
          const part = (evt.part ?? evt) as Record<string, unknown>;
          const ptype = String(part.type ?? type);
          if (ptype === 'text' && typeof part.text === 'string') {
            texts.push(part.text);
            onEvent({ type: 'text-delta', delta: part.text });
          } else if (ptype === 'tool' || ptype === 'tool_use') {
            const input = (part.state && typeof part.state === 'object' ? (part.state as { input?: unknown }).input : part.input) ?? '';
            onEvent({ type: 'tool-started', toolCallId: String(part.id ?? part.callID ?? Math.random()), name: String(part.tool ?? part.name ?? ''), summary: JSON.stringify(input).slice(0, 160) });
          } else if (ptype === 'error') {
            onEvent({ type: 'tool-completed', toolCallId: String(part.id ?? ''), ok: false, summary: String(part.error ?? JSON.stringify(part)).slice(0, 160) });
          } else if (ptype === 'step-finish' || ptype === 'step_finish' || type === 'step_finish') {
            // OpenCode 的 JSON 事件里带这一步的 tokens；没有就不记，不编
            const tk = (part.tokens ?? evt.tokens) as { input?: unknown; output?: unknown } | undefined;
            if (tk) onEvent({ type: 'usage', inputTokens: Number(tk.input ?? 0), outputTokens: Number(tk.output ?? 0) });
          }
        }
      });
      child.stderr!.on('data', (d: Buffer) => (stderr += d.toString('utf8')));
      child.on('error', (e) => settle(() => reject(new Error(`无法启动 ${CMD}：${e.message}`))));
      child.on('close', (code) => settle(() => {
        input.signal.removeEventListener('abort', onAbort);
        const answer = texts.join('').trim();
        if (input.signal.aborted) return resolve({ answer: answer || '（被中断）', sessionId, interrupted: true });
        if (code !== 0 && !answer) return reject(new Error(`${CMD} run 退出码 ${code}：${stderr.slice(0, 300) || '无错误输出'}`));
        resolve({ answer: answer || '（OpenCode 没有返回文字）', sessionId });
      }));
    });
  }

  interrupt(threadId: string) {
    killTree(this.procs.get(threadId));
  }
}
