// Codex App Server 适配器：按其公开协议实现——JSON-RPC 2.0，走 stdio，一行一条消息（JSONL）。
// 流程：initialize → thread/start（或 thread/resume）→ turn/start → 收 item/* 事件 → turn/completed。
// 审批是服务端反向请求（execCommandApproval / applyPatchApproval），我们转给 Attention 等老板，回复 {decision}。
// 注意：本机未安装 codex，此适配器未在真实命令上验证；以 probe() 结果为准。
import { spawn, type ChildProcess } from 'node:child_process';
import { killTree, track } from '../procs.js';
import { withDiscipline } from '../agentRules.js';
import type { ProviderAdapter, ProviderEvent, ProviderHost, ProviderId, TurnInput } from '../../shared/types.js';

const CMD = process.env.BOT_CODEX_CMD || 'codex';

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

class Rpc {
  private seq = 0;
  private readonly pending = new Map<number, Pending>();
  private buf = '';
  onServerRequest: ((method: string, params: Record<string, unknown>, respond: (r: unknown) => void) => void) | null = null;
  onNotification: ((method: string, params: Record<string, unknown>) => void) | null = null;

  constructor(private readonly child: ChildProcess) {
    child.stdout!.on('data', (d: Buffer) => {
      this.buf += d.toString('utf8');
      let i: number;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        let msg: Record<string, unknown>;
        try { msg = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        if (typeof msg.id === 'number' && msg.method) {
          // 服务端反向请求（审批等）
          const id = msg.id;
          this.onServerRequest?.(String(msg.method), (msg.params as Record<string, unknown>) ?? {}, (r) => this.#send({ id, result: r }));
        } else if (typeof msg.id === 'number') {
          const p = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (!p) continue;
          if (msg.error) p.reject(new Error(`${(msg.error as { message?: string }).message ?? 'rpc error'} ${JSON.stringify((msg.error as { data?: unknown }).data ?? '')}`));
          else p.resolve(msg.result);
        } else if (msg.method) {
          this.onNotification?.(String(msg.method), (msg.params as Record<string, unknown>) ?? {});
        }
      }
    });
  }

  #send(msg: Record<string, unknown>) {
    this.child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.#send({ id, method, params });
    });
  }

  notify(method: string, params: Record<string, unknown> = {}) {
    this.#send({ method, params });
  }
}

async function runOnce(args: string[], timeoutMs = 8_000): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    const c = track(spawn(CMD, args, { shell: true, windowsHide: true }));
    let out = '';
    const t = setTimeout(() => { c.kill(); resolve({ ok: false, out }); }, timeoutMs);
    c.stdout?.on('data', (d) => (out += d.toString()));
    c.stderr?.on('data', (d) => (out += d.toString()));
    c.on('error', () => { clearTimeout(t); resolve({ ok: false, out }); });
    c.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, out }); });
  });
}

export class CodexAppServerProvider implements ProviderAdapter {
  readonly id: ProviderId = 'codex-app-server';
  private readonly procs = new Map<string, ChildProcess>();

  async probe(): Promise<{ available: boolean; reason?: string }> {
    const r = await runOnce(['--version']);
    if (!r.ok) return { available: false, reason: `命令行 ${CMD} 不在 PATH 里` };
    return { available: true };
  }

  /** 登录状态：按协议 account/read；拿不到就说不知道 */
  async loginStatus(): Promise<{ login: 'ok' | 'required' | 'unknown'; detail?: string }> {
    try {
      const r = await this.#session(async (rpc) => {
        await rpc.request('initialize', { clientInfo: { name: 'bot-studio', title: 'Bot Studio', version: '0.1.0' } });
        return (await rpc.request('account/read', {})) as { account?: { email?: string; type?: string } | null; requiresOpenaiAuth?: boolean };
      });
      if (r.account) return { login: 'ok', detail: r.account.email ?? r.account.type ?? '已登录' };
      if (r.requiresOpenaiAuth === false) return { login: 'ok', detail: '不需要登录（API key）' };
      return { login: 'required', detail: '在终端登录一次' };
    } catch (e) {
      return { login: 'unknown', detail: (e as Error).message.slice(0, 120) };
    }
  }

  async models(): Promise<Array<{ id: string; label?: string; isDefault?: boolean }>> {
    const r = await this.#session(async (rpc) => {
      await rpc.request('initialize', { clientInfo: { name: 'bot-studio', version: '0.1.0' } });
      return (await rpc.request('model/list', {})) as { data?: Array<{ id: string; displayName?: string; isDefault?: boolean }> };
    });
    return (r.data ?? []).map((m) => ({ id: m.id, label: m.displayName, isDefault: m.isDefault }));
  }

  async status(): Promise<{ login: 'ok' | 'required' | 'unknown'; detail?: string; models?: Array<{ id: string; label?: string; isDefault?: boolean }>; modelsReason?: string }> {
    const l = await this.loginStatus();
    const out = { login: l.login, detail: l.detail, models: [] as Array<{ id: string; label?: string; isDefault?: boolean }>, modelsReason: undefined as string | undefined };
    try {
      out.models = await this.models();
    } catch (e) {
      out.modelsReason = `model/list 失败：${(e as Error).message.slice(0, 120)}`;
    }
    return out;
  }

  async #session<T>(fn: (rpc: Rpc) => Promise<T>): Promise<T> {
    const child = track(spawn(CMD, ['app-server'], { shell: true, windowsHide: true, stdio: 'pipe' }));
    const rpc = new Rpc(child);
    const timer = setTimeout(() => child.kill(), 20_000);
    try {
      return await fn(rpc);
    } finally {
      clearTimeout(timer);
      child.kill();
    }
  }

  async runTurn(input: TurnInput, host: ProviderHost, onEvent: (e: ProviderEvent) => void) {
    const child = track(spawn(CMD, ['app-server'], { cwd: input.agent.workspacePath, shell: true, windowsHide: true, stdio: 'pipe' }));
    const rpc = new Rpc(child);
    this.procs.set(input.threadId, child);
    let stderr = '';
    child.stderr?.on('data', (d) => (stderr += d.toString()));
    let settled = false;
    const done = (fn: () => void) => { if (!settled) { settled = true; this.procs.delete(input.threadId); child.kill(); fn(); } };
    const onAbort = () => { rpc.notify('turn/interrupt', {}); child.kill(); };
    input.signal.addEventListener('abort', onAbort, { once: true });

    return new Promise<{ answer: string; sessionId?: string; interrupted?: boolean }>((resolve, reject) => {
      // 审批：服务端反向请求 → 转给老板 → 回 {decision}
      rpc.onServerRequest = (method, params, respond) => {
        const isExec = method === 'execCommandApproval';
        const command = isExec ? String(params.command ?? '') : '';
        const ownerOnly = /(\bnpm\s+publish\b|\bgit\s+push\b|\bdeploy\b|\brelease\b|发布|上架|上线)/i;
        host
          .requestApproval({
            agentId: input.agent.id,
            turnId: input.turnId,
            kind: isExec ? (ownerOnly.test(command) ? 'publish' : 'command') : 'file-change',
            command: isExec ? command : undefined,
            cwd: isExec ? String(params.cwd ?? '') : undefined,
            path: isExec ? undefined : JSON.stringify(params.fileChanges ?? params).slice(0, 400),
            reason: isExec ? `Codex 请求执行：${command.slice(0, 160)}` : 'Codex 请求修改文件',
            ownerOnly: isExec && ownerOnly.test(command),
          })
          .then((d) => respond({ decision: d === 'accept' ? 'allow' : 'deny' }))
          .catch(() => respond({ decision: 'deny' }));
      };

      let threadId = '';
      let lastAnswer = '';
      rpc.onNotification = (method, params) => {
        const item = (params.item ?? params) as Record<string, unknown>;
        const type = String(item.type ?? '');
        const text = typeof item.text === 'string' ? (item.text as string) : '';
        if (method === 'item/completed' && type === 'agent_message' && text) lastAnswer = text;
        if (method === 'item/started' || method === 'item/completed') {
          if (type === 'agent_message' && method === 'item/completed' && text) onEvent({ type: 'text-delta', delta: text });
          else if (type === 'command_execution') onEvent({ type: 'tool-started', toolCallId: String(item.id ?? ''), name: 'command', summary: String(item.command ?? '').slice(0, 160) });
          else if (type === 'file_change') onEvent({ type: 'tool-started', toolCallId: String(item.id ?? ''), name: 'file_change', summary: JSON.stringify(item.changes ?? '').slice(0, 160) });
        } else if (method.endsWith('/delta') && text) {
          onEvent({ type: 'text-delta', delta: text });
        } else if (method === 'turn/completed') {
          const t = (params.turn ?? params) as Record<string, unknown>;
          if (t.error) return done(() => reject(new Error(`Codex 回合出错：${JSON.stringify(t.error).slice(0, 300)}`)));
          // 回合结束时 app-server 会回报 token 用量；字段缺失就不记
          const u = (t.usage ?? params.usage) as { input_tokens?: unknown; output_tokens?: unknown } | undefined;
          if (u) onEvent({ type: 'usage', inputTokens: Number(u.input_tokens ?? 0), outputTokens: Number(u.output_tokens ?? 0) });
          done(() => resolve({ answer: lastAnswer || '（Codex 没有返回文字）', sessionId: threadId || input.resumeSessionId, interrupted: input.signal.aborted }));
        }
      };

      (async () => {
        await rpc.request('initialize', { clientInfo: { name: 'bot-studio', title: 'Bot Studio', version: '0.1.0' } });
        if (input.resumeSessionId) {
          await rpc.request('thread/resume', { threadId: input.resumeSessionId });
          threadId = input.resumeSessionId;
        } else {
          const t = (await rpc.request('thread/start', {
            cwd: input.agent.workspacePath,
            model: input.agent.model || undefined,
            approvalPolicy: 'on-request',
            sandbox: input.agent.access === 'full' ? 'danger-full-access' : input.agent.access === 'workspace' ? 'workspace-write' : 'read-only',
            developerInstructions: withDiscipline(input.agent.instructions, `你是「${input.agent.name}」，按老板的要求做事。`),
          })) as { threadId?: string; id?: string };
          threadId = String(t.threadId ?? t.id ?? '');
        }
        onEvent({ type: 'session', sessionId: threadId });
        const history = input.history.slice(-6).map((h) => (h.role === 'assistant' ? `（之前你说过）${h.text}` : `（之前老板说）${h.text}`)).join('\n');
        await rpc.request('turn/start', { threadId, input: [{ type: 'text', text: history ? `${history}\n\n${input.text}` : input.text }] });
      })().catch((e) => done(() => reject(new Error(`${CMD} app-server 启动失败：${(e as Error).message} ${stderr.slice(0, 200)}`))));
      child.on('error', (e) => done(() => reject(new Error(`无法启动 ${CMD}：${e.message}`))));
      child.on('close', () => done(() => {
        if (input.signal.aborted) return resolve({ answer: lastAnswer || '（被中断）', sessionId: threadId || input.resumeSessionId, interrupted: true });
        reject(new Error(`Codex app-server 提前退出：${stderr.slice(0, 300) || '无错误输出'}`));
      }));
    });
  }

  interrupt(threadId: string) {
    killTree(this.procs.get(threadId));
  }
}
