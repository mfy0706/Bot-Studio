import type { ApiMethod, StudioApi, StudioEvent } from '@shared/types';

declare global {
  interface Window {
    studio?: StudioApi;
  }
}

/** 所有与后端的交互都经这里；错误抛出给调用方展示，不吞。 */
export const api = {
  async call<T = unknown>(method: ApiMethod, ...args: unknown[]): Promise<T> {
    if (!window.studio) throw new Error('window.studio 不存在：这个页面不是由 Bot Studio 桌面程序加载的');
    const r = await window.studio.call<T>(method, args);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  onEvent(cb: (evt: StudioEvent) => void): () => void {
    return window.studio?.onEvent(cb) ?? (() => undefined);
  },
  /** 打开系统"选择文件夹"对话框；取消返回 null */
  async pickFolder(): Promise<string | null> {
    if (!window.studio) throw new Error('window.studio 不存在');
    const r = await window.studio.pickFolder();
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  async openPath(p: string): Promise<void> {
    if (!window.studio) throw new Error('window.studio 不存在');
    const r = await window.studio.openPath(p);
    if (!r.ok) throw new Error(r.error);
  },
  async revealPath(p: string): Promise<void> {
    if (!window.studio) throw new Error('window.studio 不存在');
    const r = await window.studio.revealPath(p);
    if (!r.ok) throw new Error(r.error);
  },
  async openAgentWindow(agentId: string): Promise<void> {
    if (!window.studio) throw new Error('window.studio 不存在');
    const r = await window.studio.openAgentWindow(agentId);
    if (!r.ok) throw new Error(r.error);
  },
  async providerAction(providerId: string, action: 'login' | 'install'): Promise<{ opened: boolean; note?: string }> {
    if (!window.studio) throw new Error('window.studio 不存在');
    const r = await window.studio.providerAction(providerId, action);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  async dataInfo(): Promise<{ dir: string; sizeBytes: number; pointer: { dir: string; from?: string } | null }> {
    if (!window.studio) throw new Error('window.studio 不存在');
    const r = await window.studio.dataInfo();
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  async dataMove(target: string): Promise<{ dir: string; restart: boolean }> {
    if (!window.studio) throw new Error('window.studio 不存在');
    const r = await window.studio.dataMove(target);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  async testNotification(): Promise<void> {
    if (!window.studio) throw new Error('window.studio 不存在');
    const r = await window.studio.testNotification();
    if (!r.ok) throw new Error(r.error);
  },
};

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
