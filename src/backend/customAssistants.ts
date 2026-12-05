// 自定义助手：老板自己填一行命令，我们负责把提示词代进去、跑一次、把输出拿回来。
// 安全性说明：命令以老板本人身份运行，等同他自己在终端里敲；界面会写明这一点，不做隐式提权。
import { spawn } from 'node:child_process';
import { cliEnv } from './providers/pathEnv.js';
import { track } from './procs.js';

/** Windows 上有的程序输出 GBK、有的输出 UTF-8：先按 UTF-8 试，出现替换字符再按 GB18030 解 */
function decodeSmart(buf: Buffer): string {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  if (!utf8.includes('\uFFFD')) return utf8;
  try {
    const gb = new TextDecoder('gb18030').decode(buf);
    if (gb && !gb.includes('\uFFFD')) return gb;
  } catch {
    // 系统 ICU 不支持 gb18030 时保持 UTF-8 结果
  }
  return utf8;
}

export interface RunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code: number | null;
}

/** 把提示词安全地代进命令行：{prompt} 用引号包起来；没有占位符就追加到末尾 */
export function buildCommand(template: string, prompt: string): string {
  const quoted = `"${prompt.replace(/"/g, '\\"')}"`;
  return template.includes('{prompt}') ? template.split('{prompt}').join(quoted) : `${template} ${quoted}`;
}

export function runCustomAssistant(template: string, prompt: string, timeoutMs = 180_000): Promise<RunResult> {
  const command = buildCommand(template, prompt);
  return new Promise((resolve) => {
    // Windows 控制台默认 GBK：显式走 cmd 并先切 UTF-8，否则中文输出会乱码
    const child = process.platform === 'win32'
      ? track(spawn('cmd.exe', ['/d', '/s', '/c', command], {
          windowsHide: true,
          env: cliEnv(),
          stdio: ['ignore', 'pipe', 'pipe'],
        }))
      : track(spawn('sh', ['-c', command], {
          windowsHide: true,
          env: cliEnv(),
          stdio: ['ignore', 'pipe', 'pipe'],
        }));
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let done = false;
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      resolve({ ok: code === 0, stdout: decodeSmart(Buffer.concat(outChunks)), stderr: decodeSmart(Buffer.concat(errChunks)), code });
    };
    let total = 0;
    const timer = setTimeout(() => {
      child.kill();
      errChunks.push(Buffer.from('\n（超时，已结束进程）', 'utf8'));
      finish(null);
    }, timeoutMs);
    child.stdout?.on('data', (d: Buffer) => {
      outChunks.push(d);
      total += d.length;
      if (total > 2_000_000) child.kill();
    });
    child.stderr?.on('data', (d: Buffer) => errChunks.push(d));
    child.on('error', (e) => {
      clearTimeout(timer);
      errChunks.push(Buffer.from(e.message, 'utf8'));
      finish(null);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish(code);
    });
  });
}