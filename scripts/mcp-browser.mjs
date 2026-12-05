#!/usr/bin/env node
// Studio 内置浏览器的 MCP server（stdio）：让 CLI 助手（Claude Code / Qoder / CodeBuddy…）也能开网页、点按钮、填表。
// 它自己不碰浏览器，全部转给运行中的 Studio（127.0.0.1 + 令牌）。
// 安全：只暴露白名单操作，不提供"执行任意 JS"。
const BASE = process.env.STUDIO_BASE_URL || 'http://127.0.0.1:4319';
const TOKEN = process.env.STUDIO_TOKEN || '';
// 哪个助手在调：Bot Studio 会给每个 CLI 助手写一份带这个变量的配置，浏览器因此落到它自己那一页
const AGENT = process.env.STUDIO_AGENT_ID || '';

const TOOLS = [
  { name: 'browser_open', description: '在内置浏览器打开一个网址（老板能看到）', inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
  { name: 'browser_read', description: '读当前网页的标题、地址和正文', inputSchema: { type: 'object', properties: {} } },
  { name: 'browser_snapshot', description: '列出页面上可点/可填的元素编号', inputSchema: { type: 'object', properties: {} } },
  { name: 'browser_click', description: '点击元素（编号或 CSS 选择器）', inputSchema: { type: 'object', properties: { ref: { type: 'string' } }, required: ['ref'] } },
  { name: 'browser_type', description: '向输入框填文字；submit=true 时回车提交', inputSchema: { type: 'object', properties: { ref: { type: 'string' }, text: { type: 'string' }, submit: { type: 'boolean' } }, required: ['ref', 'text'] } },
  { name: 'browser_scroll', description: '滚动页面', inputSchema: { type: 'object', properties: { direction: { type: 'string', enum: ['up', 'down'] }, amount: { type: 'number' } }, required: ['direction'] } },
  { name: 'browser_back', description: '后退', inputSchema: { type: 'object', properties: {} } },
  { name: 'browser_forward', description: '前进', inputSchema: { type: 'object', properties: {} } },
  { name: 'browser_reload', description: '刷新', inputSchema: { type: 'object', properties: {} } },
  { name: 'browser_wait_for', description: '等元素或文字出现（最多 20 秒）', inputSchema: { type: 'object', properties: { ref: { type: 'string' }, text: { type: 'string' }, timeoutMs: { type: 'number' } } } },
  { name: 'browser_screenshot', description: '截图（老板能在浏览器面板看到）', inputSchema: { type: 'object', properties: {} } },
];

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function callStudio(op, args) {
  const res = await fetch(`${BASE}/v1/browser/${op}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, ...(AGENT ? { 'x-studio-agent': AGENT } : {}) },
    body: JSON.stringify(args ?? {}),
    signal: AbortSignal.timeout(35_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json.data;
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    return send({ jsonrpc: '2.0', id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'studio-browser', version: '1.0.0' } } });
  }
  if (method === 'notifications/initialized' || method === 'initialized') return;
  if (method === 'tools/list') {
    return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  }
  if (method === 'tools/call') {
    const name = params?.name;
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `没有这个工具：${name}` }], isError: true } });
    const op = name.replace(/^browser_/, '');
    try {
      const data = await callStudio(op, params?.arguments ?? {});
      const text = typeof data === 'string' ? data : JSON.stringify(data, null, 1);
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
    } catch (e) {
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `浏览器操作失败：${e.message}` }], isError: true } });
    }
  }
  if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: `未知方法：${method}` } });
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    void handle(msg);
  }
});