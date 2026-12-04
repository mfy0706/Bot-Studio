// preload：只暴露两个能力——call(method, args) 与 onEvent(cb)。界面拿不到 Node、拿不到 ipcRenderer。
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

export type IpcResult = { ok: true; data: unknown } | { ok: false; error: string };

contextBridge.exposeInMainWorld('studio', {
  call: (method: string, args?: unknown[]): Promise<IpcResult> => ipcRenderer.invoke('studio:call', method, args),
  pickFolder: (): Promise<IpcResult> => ipcRenderer.invoke('studio:pick-folder'),
  openPath: (p: string): Promise<IpcResult> => ipcRenderer.invoke('studio:open-path', p),
  revealPath: (p: string): Promise<IpcResult> => ipcRenderer.invoke('studio:reveal-path', p),
  openAgentWindow: (agentId: string): Promise<IpcResult> => ipcRenderer.invoke('studio:open-agent-window', agentId),
  providerAction: (providerId: string, action: 'login' | 'install'): Promise<IpcResult> => ipcRenderer.invoke('studio:provider-action', providerId, action),
  testNotification: (): Promise<IpcResult> => ipcRenderer.invoke('studio:test-notification'),
  dataInfo: (): Promise<IpcResult> => ipcRenderer.invoke('studio:data-info'),
  dataMove: (target: string): Promise<IpcResult> => ipcRenderer.invoke('studio:data-move', target),
  onEvent: (cb: (evt: unknown) => void): (() => void) => {
    const handler = (_e: IpcRendererEvent, evt: unknown) => cb(evt);
    ipcRenderer.on('studio:event', handler);
    return () => ipcRenderer.removeListener('studio:event', handler);
  },
  /** 助手发来的浏览器指令（打开、点击、读页面…），界面执行完要回 browserResult */
  onBrowserCommand: (cb: (cmd: { id: string; op: string; args: Record<string, unknown> }) => void): (() => void) => {
    const handler = (_e: IpcRendererEvent, cmd: { id: string; op: string; args: Record<string, unknown> }) => cb(cmd);
    ipcRenderer.on('studio:browser-cmd', handler);
    return () => ipcRenderer.removeListener('studio:browser-cmd', handler);
  },
  browserResult: (payload: { id: string; ok: boolean; data?: unknown; error?: string }): void => {
    ipcRenderer.send('studio:browser-result', payload);
  },
});
