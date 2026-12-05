// Claude Code 命令行：复用 Claude Code 风格 CLI 的共用适配器（claude -p --output-format stream-json）。
// 注意：本机未安装 claude，未在真实命令上验证；以 probe() 的结果为准。
import type { ProviderId } from '../../shared/types.js';
import { ClaudeStyleCliProvider, runToText } from './claudeStyleCli.js';

const CMD = process.env.BOT_CLAUDE_CMD || 'claude';
const CLAUDE_MODEL_ALIASES = ['default', 'sonnet', 'opus', 'haiku'];

export class ClaudeCliProvider extends ClaudeStyleCliProvider {
  constructor(mcpConfig?: (agentId?: string) => string | null) {
    super({
      mcpConfig,
      id: 'claude-cli' as ProviderId,
      command: () => ({ cmd: CMD, pre: [], shell: true }),
      loginHint: 'Claude Code 未登录或未安装：在终端运行  claude  完成登录',
      statusProbe: async () => {
        const v = await runToText(CMD, ['--version'], 15_000, undefined, true);
        if (!v.ok) return { login: 'unknown', detail: `命令行 ${CMD} 不在 PATH 里` };
        // Claude 没有可靠的外部登录探测命令；不乱发请求消耗额度，如实说"无法探测"
        return { login: 'unknown', detail: 'Claude 的登录状态无法从外部探测，请在其自身里确认', version: v.out.trim().split(/\r?\n/).pop(), models: CLAUDE_MODEL_ALIASES.map((id) => ({ id, label: id === 'default' ? '默认' : undefined })) };
      },
    });
  }
}
