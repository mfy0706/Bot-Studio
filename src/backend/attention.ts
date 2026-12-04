// 注意力登记处：把"需要人决定的事"（审批 / 提问）挂起、通知界面、校验回答者权限、把答案交还等待方。
// 原则：本地脚本只能代答普通事项；标记 ownerOnly 的事项只有老板本人能批。
import type { AgentSetupValues, ApprovalRequest, PendingItem, PromptRequest, Question } from '../shared/types.js';
import { newId, now } from '../shared/utils.js';

export type Decision = 'accept' | 'decline';
export interface Responder {
  /** 所有者 = 老板本人在界面里操作 */
  owner: boolean;
  /** 本地脚本（自动化 API） */
  automation?: boolean;
}

type Waiter =
  | { kind: 'approval'; resolve: (d: Decision) => void; requestId: string }
  | { kind: 'prompt'; resolve: (a: Record<string, string[]> | null) => void; requestId: string };

export class Attention {
  private readonly pending = new Map<string, PendingItem>();
  private readonly waiters = new Map<string, Waiter>();
  /** 建助手弹窗里选完接口/模型的回调 */
  private readonly choices = new Map<string, (v: AgentSetupValues) => void>();

  constructor(
    private readonly onChange: (agentId: string, pending: PendingItem[]) => void = () => {},
    private readonly onLog: (text: string) => void = () => {},
  ) {}

  list(agentId?: string): PendingItem[] {
    const all = [...this.pending.values()];
    return agentId ? all.filter((p) => p.agentId === agentId) : all;
  }

  count(agentId: string): number {
    return this.list(agentId).length;
  }

  requestApproval(
    req: Omit<ApprovalRequest, 'requestId' | 'at'>,
    onChoice?: (v: AgentSetupValues) => void,
  ): Promise<Decision> {
    const item: PendingItem = { type: 'approval', ...req, requestId: newId('req'), at: now() };
    if (onChoice) this.choices.set(item.requestId, onChoice);
    this.#add(item, { kind: 'approval', requestId: item.requestId, resolve: () => {} });
    this.onLog(`[审批挂起] ${item.agentId} ${item.kind}：${item.reason}`);
    return new Promise<Decision>((resolve) => {
      this.waiters.set(item.requestId, { kind: 'approval', requestId: item.requestId, resolve });
    });
  }

  requestInput(agentId: string, turnId: string, questions: Question[], ownerOnly = false): Promise<Record<string, string[]> | null> {
    const item: PendingItem = { type: 'prompt', requestId: newId('req'), agentId, turnId, questions, ownerOnly, at: now() };
    this.#add(item, { kind: 'prompt', requestId: item.requestId, resolve: () => {} });
    this.onLog(`[提问挂起] ${agentId}：${questions.map((q) => q.question).join(' / ')}`);
    return new Promise((resolve) => {
      this.waiters.set(item.requestId, { kind: 'prompt', requestId: item.requestId, resolve });
    });
  }

  // 回答。responder 不是所有者而事项是 ownerOnly → 拒绝（抛错），不让任何脚本替老板拍板。
  respond(
    requestId: string,
    response: { decision?: Decision; answers?: Record<string, string[]>; skip?: boolean; setup?: AgentSetupValues },
    responder: Responder,
  ): void {
    const item = this.pending.get(requestId);
    if (!item) throw new Error('该请求已结束或不存在');
    if (item.type === 'approval' && item.ownerOnly && !responder.owner) {
      throw new Error('这项批准只有所有者本人才能给');
    }
    if (item.type === 'prompt' && item.ownerOnly && !responder.owner) {
      throw new Error('这个问题只有所有者本人才能回答');
    }
    const w = this.waiters.get(requestId);
    this.waiters.delete(requestId);
    this.pending.delete(requestId);
    this.onChange(item.agentId, this.list(item.agentId));
    if (!w) return;
    if (w.kind === 'approval') {
      const d = response.decision === 'accept' ? 'accept' : 'decline';
      // 老板在弹窗里选的接口/模型：先交给等待方，再结算
      const cb = this.choices.get(requestId);
      this.choices.delete(requestId);
      if (d === 'accept' && cb && response.setup) cb(response.setup);
      this.onLog(`[审批${d === 'accept' ? '通过' : '拒绝'}] ${item.agentId}：${item.type === 'approval' ? item.reason : ''}`);
      w.resolve(d);
    } else {
      const p = item as PendingItem & { type: 'prompt' };
      const answers: Record<string, string[]> = {};
      if (!response.skip) {
        for (const q of p.questions) {
          const v = response.answers?.[q.id];
          if (v && v.length) answers[q.id] = v;
          else if (q.recommended) answers[q.id] = [q.recommended];
        }
      }
      this.onLog(`[提问回答] ${item.agentId}：${response.skip ? '跳过' : JSON.stringify(answers)}`);
      w.resolve(response.skip ? null : answers);
    }
  }

  // 中断/结束时：把该 agent 的挂起项全部以"拒绝 / 无回答"结算。
  cancelAgent(agentId: string, reason: string) {
    for (const item of this.list(agentId)) {
      const w = this.waiters.get(item.requestId);
      this.waiters.delete(item.requestId);
      this.pending.delete(item.requestId);
      if (w?.kind === 'approval') w.resolve('decline');
      else if (w) w.resolve(null);
      this.onLog(`[挂起事项被结算] ${agentId}：${reason}`);
    }
    this.onChange(agentId, []);
  }

  #add(item: PendingItem, _w: Waiter) {
    this.pending.set(item.requestId, item);
    this.onChange(item.agentId, this.list(item.agentId));
  }
}
