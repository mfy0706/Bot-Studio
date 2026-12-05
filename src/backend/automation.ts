// 本机自动化 API：只监听 127.0.0.1，必须带令牌。供本地脚本 / 其他 agent 给队友发任务、查结果、代答普通事项。
// 红线：标 ownerOnly 的事项脚本不能代批（Attention 层再拦一次）；默认关闭，需老板在设置里打开。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export interface AutomationDeps {
  dataDir: string;
  enabled: () => boolean;
  port: () => number;
  listAgents: () => Array<{ id: string; name: string; status: string; queueLength: number; pendingCount: number; allowAutomation: boolean }>;
  send: (agentId: string, text: string, expectsReply: boolean, clientMessageId?: string) => { messageId: string; deliveries: Array<{ id: string; status: string; position: number | null }> };
  getDelivery: (agentId: string, deliveryId: string) => unknown;
  listPending: (agentId: string) => unknown[];
  respond: (requestId: string, body: Record<string, unknown>) => void;
  /** 内置浏览器（没接就是 null）；只允许白名单操作，脚本通道不允许执行任意 JS */
  browser?: () => import('./browserHost.js').BrowserExec | null;
  log?: (s: string) => void;
}

export class AutomationServer {
  private server: http.Server | null = null;
  readonly token: string;

  constructor(private readonly deps: AutomationDeps) {
    const tokenFile = path.join(deps.dataDir, 'automation', 'token');
    fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
    if (fs.existsSync(tokenFile)) {
      this.token = fs.readFileSync(tokenFile, 'utf8').trim();
    } else {
      this.token = randomBytes(24).toString('hex');
      fs.writeFileSync(tokenFile, this.token, { mode: 0o600 });
    }
  }

  get running(): boolean {
    return !!this.server;
  }

  get endpointFile(): string {
    return path.join(this.deps.dataDir, 'automation', 'endpoint.json');
  }

  async sync(): Promise<void> {
    const want = this.deps.enabled();
    if (want && !this.server) await this.#listen();
    else if (!want && this.server) await this.#close();
    else if (want && this.server) {
      const addr = this.server.address();
      if (addr && typeof addr === 'object' && addr.port !== this.deps.port()) {
        await this.#close();
        await this.#listen();
      }
    }
  }

  async close(): Promise<void> {
    await this.#close();
  }

  async #listen(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const server = http.createServer((req, res) => void this.#handle(req, res));
      server.once('error', reject);
      server.listen(this.deps.port(), '127.0.0.1', () => resolve());
      this.server = server;
    });
    fs.writeFileSync(this.endpointFile, JSON.stringify({ port: this.deps.port(), tokenFile: path.join(this.deps.dataDir, 'automation', 'token'), baseUrl: `http://127.0.0.1:${this.deps.port()}` }, null, 2));
    this.deps.log?.(`[自动化 API] 已监听 127.0.0.1:${this.deps.port()}`);
  }

  async #close(): Promise<void> {
    const s = this.server;
    this.server = null;
    if (!s) return;
    // keep-alive 连接会让 close() 一直等下去，退出时把现有连接强制断开，并加超时兜底
    await new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      timer = setTimeout(done, 2_000);
      s.close(done);
      (s as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
    });
    if (fs.existsSync(this.endpointFile)) fs.unlinkSync(this.endpointFile);
    this.deps.log?.('[自动化 API] 已关闭');
  }

  #reply(res: http.ServerResponse, status: number, body: unknown) {
    const s = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) });
    res.end(s);
  }

  async #readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    let data = '';
    for await (const chunk of req) {
      data += chunk;
      if (data.length > 1_000_000) throw new Error('请求体过大');
    }
    if (!data) return {};
    const parsed = JSON.parse(data) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('请求体必须是 JSON 对象');
    return parsed as Record<string, unknown>;
  }

  async #handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const auth = req.headers.authorization ?? '';
    const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : (req.headers['x-automation-token'] as string | undefined)?.trim();
    if (token !== this.token) return this.#reply(res, 401, { error: 'invalid token' });

    try {
      const parts = url.pathname.split('/').filter(Boolean);
      const [v, resource, id, sub] = parts;
      if (v !== 'v1') return this.#reply(res, 404, { error: 'not found' });
      if (resource === 'status' && req.method === 'GET') {
        return this.#reply(res, 200, { ok: true, agents: this.deps.listAgents().length });
      }
      if (resource === 'agents' && req.method === 'GET' && !id) {
        return this.#reply(res, 200, { agents: this.deps.listAgents() });
      }
      if (resource === 'messages' && req.method === 'POST') {
        const body = await this.#readBody(req);
        const agents = this.deps.listAgents();
        const key = typeof body.agent === 'string' ? body.agent : '';
        const agent = agents.find((a) => a.id === key || a.name === key);
        if (!agent) return this.#reply(res, 404, { error: `找不到 agent：${key}` });
        if (!agent.allowAutomation) return this.#reply(res, 403, { error: `agent ${agent.name} 未允许本地脚本给它发消息` });
        if (typeof body.text !== 'string' || !body.text.trim()) return this.#reply(res, 400, { error: 'text 必填' });
        const receipt = this.deps.send(agent.id, body.text, body.expectsReply === true, typeof body.clientMessageId === 'string' ? body.clientMessageId : undefined);
        return this.#reply(res, 202, { ...receipt, agentId: agent.id });
      }
      if (resource === 'messages' && req.method === 'GET' && id && sub === undefined) {
        // 按投递 ID 查；不知道属于谁就全表找
        const found = this.deps.listAgents().map((a) => this.deps.getDelivery(a.id, id)).find((d) => d && typeof d === 'object' && (d as { id?: string }).id === id);
        if (!found) return this.#reply(res, 404, { error: `找不到投递 ${id}` });
        return this.#reply(res, 200, found);
      }
      if (resource === 'agents' && id && sub === 'pending' && req.method === 'GET') {
        return this.#reply(res, 200, { pending: this.deps.listPending(id) });
      }
      if (resource === 'pending' && id && sub === 'respond' && req.method === 'POST') {
        const body = await this.#readBody(req);
        this.deps.respond(id, body);
        return this.#reply(res, 200, { ok: true });
      }
      if (resource === 'browser' && id && req.method === 'POST') {
        // 给 CLI 助手（MCP）用的浏览器通道：只放白名单操作，eval 不允许（脚本通道不能执行任意 JS）
        const ALLOWED = new Set(['open', 'read', 'snapshot', 'click', 'type', 'scroll', 'back', 'forward', 'reload', 'wait_for', 'screenshot']);
        if (!ALLOWED.has(id)) {
          return this.#reply(res, 403, { error: `不允许的浏览器操作：${id}（脚本通道不支持 eval）` });
        }
        const exec = this.deps.browser?.();
        if (!exec || !exec.available()) return this.#reply(res, 503, { error: '内置浏览器不可用（窗口没开）' });
        const body = await this.#readBody(req);
        // 哪个助手在操作：MCP 配置里带了 STUDIO_AGENT_ID，脚本用请求头带过来；没有就落到公共页
        const who = (req.headers['x-studio-agent'] as string | undefined)?.trim() || undefined;
        const data = await exec.exec(id, body, 30_000, who);
        this.deps.log?.(`[浏览器] 脚本通道 ${id}${who ? ` · ${who}` : ''} ${JSON.stringify(body).slice(0, 120)}`);
        return this.#reply(res, 200, { ok: true, data });
      }
      return this.#reply(res, 404, { error: 'not found' });
    } catch (e) {
      const msg = (e as Error).message;
      if (/只有所有者/.test(msg)) return this.#reply(res, 403, { error: msg });
      this.#reply(res, 400, { error: msg });
    }
  }
}
