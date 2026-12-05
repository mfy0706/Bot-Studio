// 千问办公内置的 Qoder CLI（qoderclicn.exe）驱动。
// 事实（用 --help 核实）：-p 非交互、--output-format、--resume/--session-id、--model、--tools/--allowed-tools/--disallowed-tools、
// --append-system-prompt、--permission-mode / --dangerously-skip-permissions、--list-models（同时暴露登录状态）。
import type { ProviderId } from '../../shared/types.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClaudeStyleCliProvider, runToText } from './claudeStyleCli.js';
import { findQwenWorkCli } from './detect.js';

/** 凭据文件在不在（CLI 自己会报"未登录"时，用这个区分"真没登录"和"它读不到自己的凭据"） */
function credentialFile(): { path: string; exists: boolean; mtime?: string } {
  // 两个可能的配置根都看：桌面版用 .qwenworkcn，CLI 历史上写过 .qoder-cn
  const candidates = [
    path.join(os.homedir(), '.qwenworkcn', '.auth', 'user'),
    path.join(os.homedir(), '.qoder-cn', '.auth', 'user'),
  ];
  const hits = candidates
    .map((p) => {
      try {
        const st = fs.statSync(p);
        return { path: p, exists: st.size > 0, mtime: st.mtime.toISOString(), at: st.mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((x): x is { path: string; exists: boolean; mtime: string; at: number } => Boolean(x))
    .sort((a, b) => b.at - a.at);
  if (hits.length) return hits[0];
  return { path: candidates[0], exists: false };
}

/** 千问办公统一的配置根：CLI 与桌面版都放在这里，避免一个用 .qoder-cn 一个用 .qwenworkcn */
export const QWENWORK_CONFIG_DIR = path.join(os.homedir(), '.qwenworkcn');

export class QwenWorkProvider extends ClaudeStyleCliProvider {
  constructor(mcpConfig?: (agentId?: string) => string | null) {
    const exe = findQwenWorkCli();
    super({
      mcpConfig,
      id: 'qwenwork' as ProviderId,
      command: () => (exe ? { cmd: exe, pre: ['--config-dir', QWENWORK_CONFIG_DIR], shell: false } : null),
      loginHint: '千问办公的 Qoder CLI 未登录：在终端运行  qoderclicn login  登录一次',
      statusProbe: async () => {
        if (!exe) return { login: 'unknown', detail: '未找到千问办公（可用环境变量 BOT_QWENWORK_CLI 指定 qoderclicn.exe）' };
        const v = await runToText(exe, ['--version'], 15_000);
        const m = await runToText(exe, ['--config-dir', QWENWORK_CONFIG_DIR, '--list-models'], 40_000);
        const text = `${m.out}\n${m.err}`;
        const version = v.out.trim().split(/\r?\n/).pop();
        if (/Not logged in/i.test(text)) {
          const cred = credentialFile();
          return {
            login: 'required',
            detail: cred.exists
              ? `CLI 说未登录，但凭据文件在（${cred.path}，${cred.mtime ?? ''}）——多半是它自己没读出来`
              : '在终端执行 qoderclicn login',
            version,
            modelsReason: '登录后可列出模型',
          };
        }
        // 这句不等于"账号没模型"：CLI 没认出身分时也会这么报。如实写，不下结论。
        if (/no models available for your account/i.test(text)) {
          const cred = credentialFile();
          return {
            login: cred.exists ? 'ok' : 'unknown',
            detail: cred.exists
              ? 'CLI 已登录（凭据读到了），但它查不到这个 Qoder 账号的可用模型'
              : 'CLI 说没有可用模型（先确认登录）',
            version,
            models: [],
            modelsReason: 'CLI 没返回模型列表；这不代表账号没模型（千问办公桌面版用的是另一套账号）',
          };
        }
        const models = m.out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^(name|id|[-=]+|model)/i.test(l) && !/Warning|trace-warnings/i.test(l)).slice(0, 60).map((l) => ({ id: l.split(/\s{2,}|\s*\|\s*/)[0].slice(0, 80), label: l.length > 80 ? l.slice(0, 80) : undefined }));
        return models.length ? { login: 'ok', detail: '已登录', version, models } : { login: 'unknown', detail: text.trim().slice(0, 160) || '无法判断', version };
      },
    });
  }
}
