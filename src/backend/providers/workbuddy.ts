// WorkBuddy（腾讯）内置的 CodeBuddy CLI 驱动。
// 事实（用 --help 核实）：-p 非交互、--output-format、--resume、--model、--tools、--append-system-prompt、--dangerously-skip-permissions、--max-turns。
// 登录：CLI 没有 login 子命令；桌面版登录和 CLI 是两套（实测 CLI 仍报 Authentication required）。
// 只能在交互模式里输入 /login。所以这里把登录交给"打开交互式终端"，别拼一个会报错的命令。
import type { ProviderId } from '../../shared/types.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClaudeStyleCliProvider, runToText } from './claudeStyleCli.js';
import { findWorkBuddy } from './detect.js';

/** WorkBuddy 桌面版把服务端下发的模型配置缓存成快照，这里读最新的那份（含名称与价格倍率） */
function readDesktopModels(): Array<{ id: string; label?: string }> {
  try {
    const root = path.join(os.homedir(), '.workbuddy', 'storage');
    if (!fs.existsSync(root)) return [];
    let best: { file: string; at: number } | null = null;
    for (const user of fs.readdirSync(root)) {
      if (!user.startsWith('user-')) continue;
      const scoped = path.join(root, user, 'scoped');
      if (!fs.existsSync(scoped)) continue;
      for (const h of fs.readdirSync(scoped)) {
        const f = path.join(scoped, h, 'wb-product-config.json');
        if (!fs.existsSync(f)) continue;
        const at = fs.statSync(f).mtimeMs;
        if (!best || at > best.at) best = { file: f, at };
      }
    }
    if (!best) return [];
    const json = JSON.parse(fs.readFileSync(best.file, 'utf8')) as Record<string, unknown>;
    const snap = json['product-config-snapshot'] as { data?: { models?: Array<Record<string, unknown>> } } | undefined;
    const rows = snap?.data?.models ?? [];
    return rows
      .filter((m) => typeof m.id === 'string' && m.id)
      .map((m) => ({
        id: String(m.id),
        label: m.name ? `${String(m.name)}${m.credits ? ` · ${String(m.credits)}` : ''}` : undefined,
      }));
  } catch {
    return [];
  }
}

export const WORKBUDDY_LOGIN_HINT = 'CodeBuddy CLI 未登录：点「去登录」打开的窗口里输入 /login，按提示完成，然后 /exit 退出。';

/** 登录探测发一次极小的请求（会消耗一次极少额度），结果缓存 3 分钟，别每开一次设置页就打一次 */
let loginCache: { at: number; value: { login: 'ok' | 'required' | 'unknown'; detail?: string; modelsReason?: string } } | null = null;

export class WorkBuddyProvider extends ClaudeStyleCliProvider {
  constructor(mcpConfig?: (agentId?: string) => string | null) {
    const w = findWorkBuddy();
    super({
      mcpConfig,
      id: 'workbuddy' as ProviderId,
      command: () =>
        w ? (w.standalone ? { cmd: w.cli, pre: [], shell: false } : { cmd: w.node, pre: [w.cli], shell: false }) : null,
      loginHint: WORKBUDDY_LOGIN_HINT,
      statusProbe: async (force = false) => {
        if (!w) return { login: 'unknown' as const, detail: '未找到 CodeBuddy CLI（可用环境变量 BOT_WORKBUDDY_EXE 指定 codebuddy.exe）', models: [] };
        if (force) loginCache = null;
        // 独立 codebuddy.exe 直接跑；桌面版那份是 .mjs 脚本，要用它自带的 node 跑
        const runCli = (args: string[], ms: number) =>
          w.standalone ? runToText(w.cli, args, ms) : runToText(w.node, [w.cli, ...args], ms);

        // 版本与登录探测互不依赖，并发跑：串行会把等待时间叠起来，外层先超时
        const [v, p] = await Promise.all([
          runCli(['--version'], 15_000),
          // 这个 CLI 没有 status/whoami 子命令，登录状态只能靠真发一句最短请求判断
          runCli(['-p', '1', '--output-format', 'json', '--max-turns', '1'], 20_000),
        ]);
        const version = v.out.trim().split(/\r?\n/).pop();

        const now = Date.now();
        if (force || !loginCache || now - loginCache.at > 180_000) {
          const text = `${p.out}\n${p.err}`;
          if (/Authentication required|Please use \/login|not logged/i.test(text)) {
            loginCache = { at: now, value: { login: 'required', detail: 'CLI 未登录：在弹出窗口里输入 /login（桌面版登录不算）' } };
          } else if (p.ok || /"result"/.test(p.out)) {
            loginCache = { at: now, value: { login: 'ok', detail: '已登录（CLI 能正常调用）' } };
          } else {
            loginCache = { at: now, value: { login: 'unknown', detail: text.trim().slice(0, 140) || '没拿到明确结果' } };
          }
        }

        // 模型清单优先级：桌面版快照（真实、带价格）> 登录后的 models 命令 > --help 内置清单
        let models = readDesktopModels();
        let modelsReason = models.length
          ? `来自 WorkBuddy 桌面版的模型配置快照（${models.length} 个，含价格倍率）`
          : '没找到桌面版模型快照，先用 CLI 内置清单';

        // 已登录才问真实的模型清单（这条命令没登录会直接报 Authentication required）
        if (loginCache.value.login === 'ok') {
          const ml = await runCli(['models'], 25_000);
          const lines = ml.out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          const parsed = lines
            .filter((l) => !/^(name|id|model|models|available|可用)/i.test(l))
            .map((l) => l.split(/\s{2,}|\t|\s*\|\s*/)[0].trim())
            .filter((l) => l && l.length < 80);
          if (parsed.length) {
            models = parsed.map((id) => ({ id }));
            modelsReason = '来自 CLI models 命令（你账号真实可用）';
          } else {
            modelsReason = 'models 命令没返回清单，先用 --help 的内置清单';
          }
        }

        if (!models.length) {
          const h = await runCli(['--help'], 20_000);
          const m = h.out.match(/Currently supported:\s*\(([^)]+)\)/);
          models = m ? m[1].split(',').map((x) => x.trim()).filter(Boolean).map((id) => ({ id })) : [];
        }

        return { ...loginCache.value, version, models, modelsReason };
      },
    });
  }
}
