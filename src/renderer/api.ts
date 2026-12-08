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
  /** 打开系统"选择文件"对话框；默认允许图片；取消返回空数组 */
  async pickFiles(filters?: { name: string; extensions: string[] }[]): Promise<string[]> {
    if (!window.studio) throw new Error('window.studio 不存在');
    const r = await window.studio.pickFiles(filters);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  /** 读图片为 data URL（预览用）；非图片返回 null */
  async readFileData(p: string): Promise<{ dataUrl: string; size: number } | null> {
    if (!window.studio) throw new Error('window.studio 不存在');
    const r = await window.studio.readFileData(p);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  /** 粘贴板里的图片/文件（截图没有路径）：落到临时目录再当附件 */
  async savePaste(name: string, base64: string): Promise<string> {
    if (!window.studio) throw new Error('window.studio 不存在');
    const r = await window.studio.savePaste(name, base64);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  /** 把某张图片写进系统剪贴板（复制附件用） */
  async copyImage(p: string): Promise<void> {
    if (!window.studio) throw new Error('window.studio 不存在');
    const r = await window.studio.copyImage(p);
    if (!r.ok) throw new Error(r.error);
  },
  /** 拖拽文件的真实路径 */
  filePath(file: File): string {
    return window.studio?.filePath(file) ?? '';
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
