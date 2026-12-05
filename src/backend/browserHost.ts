// 浏览器能力桥：内置 agent 的工具 → 主进程 → 渲染进程里该助手自己的 <webview>。
// 工具在模型侧是函数调用；在这里落成"发一条命令给界面、等它回来"。
// agentId：每个助手用自己那一页，互不干扰；不传就是公共页（老数据/没有身份时兜底）。
export interface BrowserExec {
  /** 浏览器是否可用（窗口已开） */
  available(): boolean;
  /** 执行一条浏览器命令，超时抛错 */
  exec(op: string, args: Record<string, unknown>, timeoutMs?: number, agentId?: string): Promise<unknown>;
}

/** 浏览器命令的返回体（渲染进程回传） */
export interface BrowserResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}
