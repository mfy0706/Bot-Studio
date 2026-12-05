// ACP（Agent Client Protocol）最简客户端：起一个 ACP agent 子进程，握手 → 开会话 → 发一句话 → 收流式回复。
// 用官方库 @zed-industries/agent-client-protocol 的 ClientSideConnection，自己不做 JSON-RPC。
// 权限：一律拒绝（cancelled），不在这一版放开工具调用，避免绕过 Studio 的授权层。
import { ClientSideConnection, ndJsonStream } from '@zed-industries/agent-client-protocol';
import { spawn } from 'node:child_process';
import { track } from '../procs.js';
import { Readable, Writable } from 'node:stream';
import { cliEnv } from './pathEnv.js';

export interface AcpRunResult {
  ok: boolean;
  text: string;
  error?: string;
}

export async function runAcp(command: string, prompt: string, cwd: string, timeoutMs = 180_000): Promise<AcpRunResult> {
  const child = track(spawn(command, {
    shell: true,
    windowsHide: true,
    cwd,
    env: cliEnv({ CI: '1' }),
    stdio: ['pipe', 'pipe', 'pipe'],
  }));
  if (!child.stdin || !child.stdout) {
    child.kill();
    return { ok: false, text: '', error: '无法连接到 ACP 进程的标准输入输出' };
  }

  let stderr = '';
  child.stderr?.on('data', (d: Buffer) => (stderr += d.toString('utf8')));

  const stream = ndJsonStream(
    Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
  );

  let text = '';
  const conn = new ClientSideConnection(
    () => ({
      async requestPermission() {
        // 这一版不放开工具权限：直接按"取消"回复，agent 会自己收尾
        return { outcome: { outcome: 'cancelled' as const } };
      },
      async sessionUpdate(note) {
        const u = note.update;
        if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
          text += u.content.text;
        }
      },
    }),
    stream,
  );

  let timer: NodeJS.Timeout | null = null;
  const work = (async (): Promise<AcpRunResult> => {
    try {
      await conn.initialize({ protocolVersion: 1, clientCapabilities: {} });
      const session = await conn.newSession({ cwd, mcpServers: [] });
      await conn.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: prompt }] });
      return { ok: true, text: text.trim() };
    } catch (e) {
      return { ok: false, text: text.trim(), error: `${(e as Error).message.slice(0, 400)}${stderr ? `\n${stderr.slice(0, 400)}` : ''}` };
    }
  })();

  const timeout = new Promise<AcpRunResult>((resolve) => {
    timer = setTimeout(() => {
      resolve({ ok: false, text: text.trim(), error: `等了 ${Math.round(timeoutMs / 1000)} 秒没握上手：这个程序可能不是 ACP agent，或者它要先登录。${stderr ? `\n${stderr.slice(0, 300)}` : ''}` });
    }, timeoutMs);
  });

  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    child.kill();
  }
}