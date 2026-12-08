// MCP（Model Context Protocol）客户端：按助手启动插件声明的本地 stdio server，
// 把它们的工具暴露给内置模型（direct），也给 CLI 助手生成配置用。
// 只跑用户亲手"加入插件"后落到工作区的 server；进程统一登记，退出时一起清掉。
import { spawn, type ChildProcess } from 'node:child_process';
import { track } from './procs.js';
import { cliEnv } from './providers/pathEnv.js';

export interface McpServerSpec {
  /** 插件 id，同时用作工具前缀与配置里的 key */
  id: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  /** server 的工作目录（一般就是助手工作区） */
  cwd: string;
}

export interface McpToolInfo {
  server: string;
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

const PROTOCOL = '2024-11-05';

class McpClient {
  #proc: ChildProcess | null = null;
  #seq = 0;
  #buf = '';
  #pending = new Map<number, Pending>();
  #closed = false;
  #stderr = '';

  constructor(private readonly spec: McpServerSpec, private readonly log: (s: string) => void) {}

  async start(): Promise<void> {
    if (this.#proc) return;
    const child = await this.#spawn();
    this.#proc = child;
    child.stdout?.on('data', (d: Buffer) => this.#onData(d.toString()));
    child.stderr?.on('data', (d: Buffer) => {
      this.#stderr = `${this.#stderr}${d.toString()}`.slice(-2_000);
    });
    child.on('exit', (code) => {
      this.#closed = true;
      const why = `MCP server「${this.spec.name}」退出（code=${code ?? '未知'}）${this.#stderr ? `：${this.#stderr.slice(-300)}` : ''}`;
      for (const p of this.#pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(why));
      }
      this.#pending.clear();
      if (code !== 0 && code !== null) this.log(`[MCP] ${why}`);
    });
    await this.request('initialize', {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'Bot Studio', version: '1.0.0' },
    }, 30_000);
    this.notify('notifications/initialized', {});
  }

  async #spawn(): Promise<ChildProcess> {
    const attempt = (cmd: string) => new Promise<ChildProcess>((resolve, reject) => {
      // 新版 Node（CVE-2024-27980 之后）不允许直接 spawn .cmd/.bat，会抛 EINVAL；
      // 这类脚本必须交给 shell 起，否则 npx 系插件（rea-agents 等）一律起不来
      const needsShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd);
      const p = spawn(cmd, this.spec.args, {
        cwd: this.spec.cwd,
        // 用 cliEnv：插件装好的工具（uvx、blender 等）在 <数据目录>/tools/bin，要靠额外 PATH 才找得到
        env: cliEnv(this.spec.env),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: needsShell,
      });
      const onErr = (e: Error) => reject(e);
      p.once('error', onErr);
      p.once('spawn', () => {
        p.off('error', onErr);
        resolve(track(p));
      });
    });
    try {
      return await attempt(this.spec.command);
    } catch (e) {
      // Windows 上 npx 实际是 npx.cmd，直接 spawn 会 ENOENT，补一次后缀
      if (process.platform === 'win32' && !/\.(cmd|exe|bat)$/i.test(this.spec.command)) {
        try {
          return await attempt(`${this.spec.command}.cmd`);
        } catch {
          // 落到下面的统一报错
        }
      }
      throw new Error(`启动 MCP server「${this.spec.name}」失败：${(e as Error).message}（命令：${this.spec.command}）`);
    }
  }

  #onData(chunk: string) {
    this.#buf += chunk;
    let idx = this.#buf.indexOf('\n');
    while (idx >= 0) {
      const line = this.#buf.slice(0, idx).trim();
      this.#buf = this.#buf.slice(idx + 1);
      if (line) this.#onLine(line);
      idx = this.#buf.indexOf('\n');
    }
  }

  #onLine(line: string) {
    let msg: { id?: number | string; result?: unknown; error?: { message?: string }; method?: string };
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      return; // 非 JSON 输出（有的 server 会打日志）直接忽略
    }
    if (msg.method && msg.id === undefined) return; // server 主动通知/请求，暂不处理
    if (typeof msg.id !== 'number') return;
    const p = this.#pending.get(msg.id);
    if (!p) return;
    this.#pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(msg.error.message || 'MCP 调用失败'));
    else p.resolve(msg.result);
  }

  request(method: string, params: Record<string, unknown>, timeoutMs = 30_000): Promise<unknown> {
    if (!this.#proc || this.#closed) return Promise.reject(new Error(`MCP server「${this.spec.name}」没有在运行`));
    const id = ++this.#seq;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`MCP 调用超时（${method}，${timeoutMs}ms）`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#proc?.stdin?.write(`${payload}\n`);
    });
  }

  notify(method: string, params: Record<string, unknown>) {
    if (!this.#proc || this.#closed) return;
    this.#proc.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async listTools(): Promise<McpToolInfo[]> {
    const out: McpToolInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const res = (await this.request('tools/list', cursor ? { cursor } : {})) as {
        tools?: Array<{ name?: string; description?: string; inputSchema?: Record<string, unknown> }>;
        nextCursor?: string;
      };
      for (const t of res.tools ?? []) {
        if (!t?.name) continue;
        out.push({
          server: this.spec.id,
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
        });
      }
      cursor = res.nextCursor;
      if (!cursor) break;
    }
    return out;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const res = (await this.request('tools/call', { name, arguments: args }, 120_000)) as {
      content?: Array<{ type?: string; text?: string }>;
      isError?: boolean;
      structuredContent?: unknown;
    };
    const texts = (res.content ?? []).filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text as string);
    const body = texts.length ? texts.join('\n') : res.structuredContent ? JSON.stringify(res.structuredContent) : '（无输出）';
    return res.isError ? `MCP 返回错误：${body}` : body;
  }

  close(): void {
    this.#closed = true;
    try {
      this.#proc?.stdin?.end();
    } catch {
      // stdin 已经关了
    }
    try {
      this.#proc?.kill();
    } catch {
      // 进程已经没了
    }
    this.#proc = null;
  }
}

/**
 * 按 (助手, 插件) 管理 MCP 进程：第一次用到才启动；插件被移除/助手被删/程序退出时关掉。
 * server 起不来只记日志并跳过，不阻断这一轮对话。
 */
export class McpHost {
  #clients = new Map<string, { sig: string; client: McpClient; tools: McpToolInfo[] }>();

  constructor(private readonly log: (s: string) => void) {}

  #key(agentId: string, serverId: string) {
    return `${agentId}::${serverId}`;
  }

  #sig(s: McpServerSpec) {
    return JSON.stringify([s.command, s.args, s.env, s.cwd]);
  }

  /** 这个助手当前可用的全部 MCP 工具（含启动 server） */
  async toolsFor(agentId: string, servers: McpServerSpec[]): Promise<McpToolInfo[]> {
    const out: McpToolInfo[] = [];
    const alive = new Set(servers.map((s) => this.#key(agentId, s.id)));
    // 插件被移除后，把对应进程关掉
    for (const [k, v] of this.#clients) {
      if (k.startsWith(`${agentId}::`) && !alive.has(k)) {
        v.client.close();
        this.#clients.delete(k);
      }
    }
    for (const spec of servers) {
      const key = this.#key(agentId, spec.id);
      const sig = this.#sig(spec);
      const hit = this.#clients.get(key);
      if (hit && hit.sig === sig) {
        out.push(...hit.tools);
        continue;
      }
      if (hit) {
        hit.client.close();
        this.#clients.delete(key);
      }
      const client = new McpClient(spec, this.log);
      try {
        await client.start();
        const tools = await client.listTools();
        this.#clients.set(key, { sig, client, tools });
        out.push(...tools);
        this.log(`[MCP] 已连接「${spec.name}」，${tools.length} 个工具`);
      } catch (e) {
        client.close();
        this.log(`[MCP] 「${spec.name}」不可用：${(e as Error).message}`);
      }
    }
    return out;
  }

  async call(agentId: string, serverId: string, tool: string, args: Record<string, unknown>): Promise<string> {
    const hit = this.#clients.get(this.#key(agentId, serverId));
    if (!hit) throw new Error(`MCP server「${serverId}」没有连接`);
    return hit.client.callTool(tool, args);
  }

  closeAgent(agentId: string): void {
    for (const [k, v] of this.#clients) {
      if (!k.startsWith(`${agentId}::`)) continue;
      v.client.close();
      this.#clients.delete(k);
    }
  }

  closeAll(): void {
    for (const v of this.#clients.values()) v.client.close();
    this.#clients.clear();
  }
}
