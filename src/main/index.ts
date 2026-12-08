// 主进程：开窗口、守 IPC 边界、把界面指令转给后端、把后端事件推给界面。
// 安全：界面沙箱化、无 Node、只认自己加载的页面发来的 IPC；拒绝所有网页权限请求。
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, Notification, session, shell } from 'electron';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Studio } from '../backend/studio.js';
import { killAllTrees } from '../backend/procs.js';
import { API_METHODS, type ApiMethod, type StudioEvent } from '../shared/types.js';
import { ACCESS_LABELS } from '../shared/utils.js';

const HERE = path.dirname(fileURLToPath(import.meta.url)); // dist/main
const STUDIO_ROOT = path.resolve(HERE, '..', '..'); // studio/
const LEGACY_BOT_ROOT = path.resolve(STUDIO_ROOT, '..'); // E:\AIxiangmu\bot
const DEV_URL = process.env.VITE_DEV_SERVER_URL || '';
const HEADLESS = process.argv.includes('--headless');
/** --screenshot=<png>：后台开隐藏窗口，加载界面后截图保存再退出（自检用） */
const SHOT = process.argv.find((a) => a.startsWith('--screenshot='))?.slice('--screenshot='.length);

const METHODS = new Set<ApiMethod>(API_METHODS);

let logFile: string | null = null;
const log = (s: string) => {
  const line = `${new Date().toISOString()} ${s}\n`;
  try {
    // userData 只有在 app 就绪后才拿得到；没就绪就先记到内存，就绪后补写
    logFile ??= path.join(app.getPath('userData'), 'main.log');
    fs.appendFileSync(logFile, line);
  } catch {
    pendingLogs.push(line);
  }
};
const pendingLogs: string[] = [];

function flushLogs() {
  try {
    logFile ??= path.join(app.getPath('userData'), 'main.log');
    if (pendingLogs.length) {
      fs.appendFileSync(logFile, pendingLogs.join(''));
      pendingLogs.length = 0;
    }
  } catch {
    // 日志目录不可用不影响运行
  }
}

let studio: Studio | null = null;
let win: BrowserWindow | null = null;
/** 正在收尾退出：拦一次 close/before-quit，等状态落盘和进程清理完再走 */
let quitting = false;

/**
 * 唯一的退出路径：停助手 → 把在跑的一轮标成中断 → 杀光子进程树 → 关库 → 退出。
 * 最多等 4 秒，避免某个 provider 卡住把退出也拖住。
 */
async function gracefulQuit(): Promise<void> {
  if (quitting) return;
  quitting = true;
  log('[退出] 开始收尾：停助手、存状态、清理子进程');
  try {
    await Promise.race([studio?.close() ?? Promise.resolve(), new Promise((r) => setTimeout(r, 4_000))]);
  } catch (e) {
    log(`[退出] 收尾出错：${(e as Error).message}`);
  }
  const n = killAllTrees();
  // 等一小会儿让 taskkill / SIGKILL 真正落到进程上，再退出；否则 mac 上偶尔会留下刚 fork 的孙进程
  await new Promise((r) => setTimeout(r, 300));
  log(`[退出] 清理子进程 ${n} 个，退出`);
  app.exit(0);
}

/** 界面通过"选择文件"对话框拿到的路径才允许读回（用于图片预览/发给模型） */
const allowedReadPaths = new Set<string>();
const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.bmp': 'image/bmp',
};

// ===== 内置浏览器桥：助手的浏览器工具 → 界面里的 <webview> =====
type BrowserReply = { ok: boolean; data?: unknown; error?: string };
const browserPending = new Map<string, (r: BrowserReply) => void>();
let browserSeq = 0;
const browserExec: import('../backend/browserHost.js').BrowserExec = {
  available: () => Boolean(win && !win.isDestroyed()),
  exec: (op, args, timeoutMs = 30_000, agentId) =>
    new Promise((resolve, reject) => {
      const w = win;
      if (!w || w.isDestroyed()) return reject(new Error('窗口没开'));
      const id = `b${++browserSeq}`;
      const timer = setTimeout(() => {
        browserPending.delete(id);
        reject(new Error('浏览器操作超时（页面可能没加载完，或界面没响应）'));
      }, timeoutMs);
      browserPending.set(id, (r) => {
        clearTimeout(timer);
        browserPending.delete(id);
        if (r.ok) resolve(r.data);
        else reject(new Error(r.error ?? '浏览器操作失败'));
      });
      w.webContents.send('studio:browser-cmd', { id, op, args, agentId });
    }),
};

ipcMain.on('studio:browser-result', (event, payload) => {
  if (!trusted(event.senderFrame?.url)) return;
  const p = payload as { id?: string; ok?: boolean; data?: unknown; error?: string };
  if (!p?.id) return;
  browserPending.get(p.id)?.({ ok: Boolean(p.ok), data: p.data, error: p.error });
});

function trusted(url: string | undefined): boolean {
  if (!url) return false;
  if (DEV_URL && url.startsWith(DEV_URL)) return true;
  return url.startsWith('file://') && url.includes('/dist/renderer/');
}

async function createWindow(hidden = false, extraHash = '') {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: 'Bot Studio',
    backgroundColor: '#1e1e24',
    // 自检时窗口默认隐藏；加 --screenshot-show 才真的显示（隐藏窗口不重绘，截出来会是旧画面）
    show: !HEADLESS && (!hidden || process.argv.includes('--screenshot-show')),
    webPreferences: {
      preload: path.join(HERE, '..', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      // 内置浏览器用 <webview>：它有自己的进程与权限，主窗口这层必须显式打开
      webviewTag: true,
    },
  });

  // 关主窗口 = 彻底退出：先停助手、存状态、杀进程树，再真正退出。
  // 不做「收到托盘继续跑」，老板要的是关掉就结束。
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    void gracefulQuit();
  });

  // 内置浏览器的 <webview> 只允许 http/https，且不给 Node、不挂 preload，避免网页拿到本机能力
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    if (!/^https?:\/\//i.test(String(params.src ?? ''))) event.preventDefault();
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => {
    // 外链一律交给系统浏览器，不在应用里开新窗口
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  if (DEV_URL) {
    await win.loadURL(DEV_URL);
  } else {
    const panelArg = process.argv.find((a) => a.startsWith('--panel='))?.slice('--panel='.length);
    const viewArg = process.argv.find((a) => a.startsWith('--view='))?.slice('--view='.length);
    const pluginArg = process.argv.find((a) => a.startsWith('--plugin='))?.slice('--plugin='.length);
    const tabArg = process.argv.find((a) => a.startsWith('--tab='))?.slice('--tab='.length);
    const sectionArg = process.argv.find((a) => a.startsWith('--section='))?.slice('--section='.length);
    const channelArg = process.argv.find((a) => a.startsWith('--channel='))?.slice('--channel='.length);
    const settingsArg = process.argv.find((a) => a.startsWith('--settings='))?.slice('--settings='.length);
    const newArg = process.argv.find((a) => a.startsWith('--new='))?.slice('--new='.length);
    const expandArg = process.argv.find((a) => a.startsWith('--expand='))?.slice('--expand='.length);
    const hash = [
      viewArg ? `view=${viewArg}` : '',
      panelArg ? `panel=${panelArg}` : '',
      pluginArg ? `plugin=${pluginArg}` : '',
      tabArg ? `tab=${tabArg}` : '',
      sectionArg ? `section=${sectionArg}` : '',
      channelArg ? `channel=${channelArg}` : '',
      settingsArg ? `settings=${settingsArg}` : '',
      newArg ? `new=${newArg}` : '',
      expandArg ? `expand=${expandArg}` : '',
      extraHash,
    ].filter(Boolean).join('&');
    await win.loadFile(path.join(STUDIO_ROOT, 'dist', 'renderer', 'index.html'), hash ? { hash } : undefined);
  }
}

/** 数据目录指针：存在 Electron 的 userData 里，指到真正的数据目录（可以换到别的盘） */
function pointerFile(): string {
  return path.join(app.getPath('userData'), 'data-location.json');
}

function readPointer(): { dir: string; from?: string } | null {
  try {
    const j = JSON.parse(fs.readFileSync(pointerFile(), 'utf8')) as { dir?: string; from?: string };
    return j?.dir ? { dir: j.dir, from: j.from } : null;
  } catch {
    return null;
  }
}

function countFiles(dir: string): number {
  try {
    let n = 0;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) n += countFiles(path.join(dir, e.name));
      else n += 1;
    }
    return n;
  } catch {
    return 0;
  }
}

/** 默认数据目录：打包版就放在安装目录下的 data（装 D 盘就不占 C 盘）；装到只读位置才回退用户目录 */
function installDataDir(): { dir: string; writable: boolean } {
  if (!app.isPackaged) return { dir: path.join(os.homedir(), '.bot-studio'), writable: true };
  const base = path.dirname(app.getPath('exe'));
  // 数据放在安装目录的“同级”目录：卸载只清安装目录本身，数据不会被删
  const dir = path.join(path.dirname(base), 'BotStudio-data');
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.write-ok'), String(Date.now()), 'utf8');
    return { dir, writable: true };
  } catch {
    return { dir: path.join(os.homedir(), '.bot-studio'), writable: false };
  }
}

/** 老用户兼容：装到新版本时，安装目录还是空的、但用户目录已有数据，就先继续用旧的，别让人以为数据丢了 */
function pickDefaultDataDir(): string {
  const inst = installDataDir();
  if (!inst.writable) {
    log('[数据目录] 安装目录不可写（可能装在 Program Files），改用用户目录');
    return inst.dir;
  }
  // 旧版本把数据放在安装目录下的 data：升级后搬到同级目录，避免卸载/覆盖时被删
  if (app.isPackaged) {
    const oldDir = path.join(path.dirname(app.getPath('exe')), 'data');
    const instEmpty = !fs.existsSync(inst.dir) || fs.readdirSync(inst.dir).every((f) => f === '.write-ok');
    const oldHasData = fs.existsSync(oldDir) && fs.readdirSync(oldDir).some((f) => f !== '.write-ok');
    if (oldDir !== inst.dir && instEmpty && oldHasData) {
      try {
        fs.cpSync(oldDir, inst.dir, { recursive: true });
        fs.writeFileSync(path.join(inst.dir, '.migrated-from.txt'), `从 ${oldDir} 迁移于 ${new Date().toISOString()}\n`, 'utf8');
        log(`[迁移] 已把数据从 ${oldDir} 复制到 ${inst.dir}`);
      } catch (e) {
        log(`[迁移] 失败：${(e as Error).message}`);
      }
    }
  }
  const legacy = path.join(os.homedir(), '.bot-studio');
  const instHasData = fs.existsSync(inst.dir) && fs.readdirSync(inst.dir).some((f) => f !== '.write-ok');
  const legacyHasData = fs.existsSync(legacy) && fs.readdirSync(legacy).length > 0;
  if (!instHasData && legacyHasData) {
    log(`[数据目录] 沿用已有数据：${legacy}（安装目录还是空的）`);
    return legacy;
  }
  return inst.dir;
}

/** 启动时：若指针指向新目录且那里还是空的，就把旧目录整个搬过去（复制，旧的不动） */
function resolveDataDirWithMigration(): string {
  const p = readPointer();
  if (!p) return pickDefaultDataDir();
  const from = p.from && p.from !== p.dir ? p.from : '';
  if (from && fs.existsSync(from) && countFiles(from) > 0 && (!fs.existsSync(p.dir) || countFiles(p.dir) === 0)) {
    try {
      fs.mkdirSync(p.dir, { recursive: true });
      fs.cpSync(from, p.dir, { recursive: true });
      fs.writeFileSync(path.join(p.dir, '.migrated-from.txt'), `从 ${from} 迁移于 ${new Date().toISOString()}\n`, 'utf8');
      log(`[迁移] 已把数据从 ${from} 复制到 ${p.dir}`);
    } catch (e) {
      log(`[迁移] 复制失败：${(e as Error).message}（继续用旧目录）`);
      return from;
    }
  }
  return p.dir;
}

async function bootstrap() {
  // 开发版：studio/ 的上一级就是旧 bot；打包版装在哪不确定，交给设置里的 legacyBotRoot
  const dataDirArg = process.argv.find((a) => a.startsWith('--data-dir='))?.slice('--data-dir='.length);
  const resolvedDataDir = dataDirArg || resolveDataDirWithMigration();
  studio = new Studio({ dataDir: resolvedDataDir, legacyBotRoot: app.isPackaged ? '' : LEGACY_BOT_ROOT, log, browser: browserExec });
  await studio.start();
  log(`[启动] 数据目录 ${studio.paths.dataDir}`);
  log('[启动] 助手待命：不自动执行任何队列，等你发消息 / 恢复队列 / 手动跑定时任务后才开始');
  if (studio.orchestratorError) log(`[流水线] ${studio.orchestratorError}（可在设置里指定旧 bot 目录）`);

  studio.bus.on('*' as StudioEvent['type'], (evt) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('studio:event', evt);
    }
    // 助手需要老板处理时弹系统通知（开关 + 预览都在设置里）
    if (evt.type === 'pending-changed' && evt.pending.length > 0 && studio && Notification.isSupported()) {
      const s = studio.settings.get();
      if (!s.desktopNotifications) return;
      const a = studio.agents.get(evt.agentId);
      const first = evt.pending[0];
      const raw = first.type === 'approval' ? (first.reason || first.command || '需要你批准') : (first.questions[0]?.question ?? '需要你回答');
      const body = s.notificationPreview ? raw.slice(0, 140) : '助手需要你处理';
      try {
        new Notification({ title: `${a?.name ?? '助手'} · Bot Studio`, body, silent: false }).show();
      } catch {
        // 系统不允许通知时静默跳过，不影响主流程
      }
    }
  });

  ipcMain.handle('studio:test-notification', async (event) => {
    if (!trusted(event.senderFrame?.url)) return { ok: false, error: '来源不受信任' };
    if (!Notification.isSupported()) return { ok: false, error: '这台电脑不支持系统通知' };
    try {
      new Notification({ title: 'Bot Studio', body: '通知已开启：助手需要你处理时会像这样提醒你。' }).show();
      return { ok: true, data: null };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  ipcMain.handle('studio:open-agent-window', async (event, agentId: unknown) => {
    if (!trusted(event.senderFrame?.url)) return { ok: false, error: '来源不受信任' };
    if (typeof agentId !== 'string' || !agentId) return { ok: false, error: '缺少助手 id' };
    // 新窗口：同一个界面，hash 指定要打开的助手（不与主窗口抢 win 变量）
    const child = new BrowserWindow({
      width: 1100,
      height: 820,
      minWidth: 820,
      minHeight: 560,
      title: 'Bot Studio',
      backgroundColor: '#1e1e24',
      webPreferences: {
        preload: path.join(HERE, '..', 'preload', 'index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
      },
    });
    child.setMenuBarVisibility(false);
    const hash = `section=agents&agent=${encodeURIComponent(agentId)}`;
    if (DEV_URL) await child.loadURL(`${DEV_URL}#${hash}`);
    else await child.loadFile(path.join(STUDIO_ROOT, 'dist', 'renderer', 'index.html'), { hash });
    return { ok: true, data: null };
  });

  ipcMain.handle('studio:provider-action', async (event, providerId: unknown, action: unknown) => {
    if (!trusted(event.senderFrame?.url)) return { ok: false, error: '来源不受信任' };
    if (typeof providerId !== 'string' || (action !== 'login' && action !== 'install')) return { ok: false, error: '参数不合法' };
    if (!studio) return { ok: false, error: '后端尚未启动' };
    try {
      // 命令由后端生成（固定常量），渲染进程只传 id + 动作名
      const r = (await studio.handle('providers.action' as ApiMethod, [providerId, action])) as { command: string; note?: string };
      // 写一个临时 .cmd 再执行：命令只被 cmd 解析一次，中文不乱码，跑完窗口留着方便看结果
      const launcher = path.join(app.getPath('temp'), `botstudio-action-${Date.now()}.cmd`);
      // launcher 只用 ASCII：cmd 读 .cmd 时按当前代码页解析，中文（UTF-8 字节）会被解成乱码并把命令行搞坏
      fs.writeFileSync(launcher, `@echo off\r\nchcp 65001>nul\r\ntitle Bot Studio\r\n${r.command}\r\necho.\r\necho [done] You can close this window now.\r\npause\r\n`, 'ascii');
      // 用 verbatim 参数把命令行原样交给 cmd：里面已经有正确的引号，Node 不要再加一层
      const child = spawn('cmd.exe', ['/c', `start "" cmd.exe /k "${launcher}"`], {
        windowsVerbatimArguments: true,
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.on('error', (e) => log(`[服务商] 打开窗口失败：${e.message}`));
      child.unref();
      log(`[服务商] 已请求打开登录窗口：${launcher}`);
      return { ok: true, data: { opened: true, note: r.note } };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  ipcMain.handle('studio:data-info', async (event) => {
    if (!trusted(event.senderFrame?.url)) return { ok: false, error: '来源不受信任' };
    if (!studio) return { ok: false, error: '后端尚未启动' };
    const dir = studio.paths.dataDir;
    let bytes = 0;
    try {
      const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const f = path.join(d, e.name);
          if (e.isDirectory()) walk(f);
          else bytes += fs.statSync(f).size;
        }
      };
      walk(dir);
    } catch {
      // 读不到就按 0 算
    }
    return { ok: true, data: { dir, sizeBytes: bytes, pointer: readPointer() } };
  });

  ipcMain.handle('studio:data-move', async (event, target: unknown) => {
    if (!trusted(event.senderFrame?.url)) return { ok: false, error: '来源不受信任' };
    if (!studio) return { ok: false, error: '后端尚未启动' };
    if (typeof target !== 'string' || !path.isAbsolute(target)) return { ok: false, error: '路径不合法' };
    const dir = path.resolve(target);
    const lower = dir.toLowerCase();
    if (lower.includes('program files')) return { ok: false, error: '不能放在 Program Files（那里只读，程序存不了数据）' };
    if (dir === studio.paths.dataDir) return { ok: false, error: '和当前目录一样' };
    try {
      fs.writeFileSync(
        pointerFile(),
        JSON.stringify({ dir, from: studio.paths.dataDir, at: new Date().toISOString() }, null, 2),
        'utf8',
      );
      log(`[数据目录] 已指向 ${dir}（下次启动时会把旧数据复制过去）`);
      return { ok: true, data: { dir, restart: true } };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  ipcMain.handle('studio:open-path', async (event, p: unknown) => {
    if (!trusted(event.senderFrame?.url)) return { ok: false, error: '来源不受信任' };
    if (typeof p !== 'string' || !path.isAbsolute(p)) return { ok: false, error: '路径不合法' };
    const err = await shell.openPath(p);
    return err ? { ok: false, error: err } : { ok: true, data: null };
  });
  ipcMain.handle('studio:reveal-path', async (event, p: unknown) => {
    if (!trusted(event.senderFrame?.url)) return { ok: false, error: '来源不受信任' };
    if (typeof p !== 'string' || !path.isAbsolute(p)) return { ok: false, error: '路径不合法' };
    shell.showItemInFolder(p);
    return { ok: true, data: null };
  });

  ipcMain.handle('studio:pick-folder', async (event) => {    if (!trusted(event.senderFrame?.url)) return { ok: false, error: '来源不受信任' };
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    return { ok: true, data: r.canceled ? null : (r.filePaths[0] ?? null) };
  });

  ipcMain.handle('studio:pick-files', async (event, filters: unknown) => {
    if (!trusted(event.senderFrame?.url)) return { ok: false as const, error: '来源不受信任' };
    const defaultFilters = [
      { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] },
      { name: '所有文件', extensions: ['*'] },
    ];
    const r = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: Array.isArray(filters) && filters.length ? (filters as { name: string; extensions: string[] }[]) : defaultFilters,
    });
    const files = r.canceled ? [] : r.filePaths;
    for (const f of files) allowedReadPaths.add(path.resolve(f));
    return { ok: true as const, data: files };
  });

  // 读回图片（data URL）：只允许「界面选过的文件」和「数据目录里的附件」，避免变成任意文件读取
  ipcMain.handle('studio:read-file-data', async (event, p: unknown) => {
    if (!trusted(event.senderFrame?.url)) return { ok: false as const, error: '来源不受信任' };
    const raw = typeof p === 'string' ? p : '';
    if (!raw) return { ok: false as const, error: '缺少路径' };
    let abs = path.resolve(raw);
    // 聊天里的附件传的是相对 transfers 根目录的路径
    if (!fs.existsSync(abs) && studio) {
      const cand = path.join(studio.paths.transfersRoot, raw);
      if (fs.existsSync(cand)) abs = cand;
    }
    const mime = IMAGE_MIME[path.extname(abs).toLowerCase()];
    if (!mime) return { ok: true as const, data: null };
    const underData = studio ? path.relative(studio.paths.dataDir, abs) : '..';
    const inData = underData && !underData.startsWith('..') && !path.isAbsolute(underData);
    if (!allowedReadPaths.has(abs) && !inData) return { ok: false as const, error: '这个文件没有授权读取' };
    try {
      const st = fs.statSync(abs);
      if (!st.isFile()) return { ok: false as const, error: '不是文件' };
      if (st.size > 20 * 1024 * 1024) return { ok: false as const, error: '图片太大（>20MB）' };
      const b64 = fs.readFileSync(abs).toString('base64');
      return { ok: true as const, data: { dataUrl: `data:${mime};base64,${b64}`, size: st.size } };
    } catch (e) {
      return { ok: false as const, error: (e as Error).message };
    }
  });

  // 粘贴板里的截图/文件没有真实路径：落到数据目录的 paste 子目录，再当普通附件走
  ipcMain.handle('studio:save-paste', async (event, payload: unknown) => {
    if (!trusted(event.senderFrame?.url)) return { ok: false as const, error: '来源不受信任' };
    if (!studio) return { ok: false as const, error: '后端尚未启动' };
    const p = (payload ?? {}) as { name?: unknown; base64?: unknown };
    const name = typeof p.name === 'string' ? p.name : '';
    const b64 = typeof p.base64 === 'string' ? p.base64 : '';
    if (!b64) return { ok: false as const, error: '没有内容' };
    let buf: Buffer;
    try {
      buf = Buffer.from(b64, 'base64');
    } catch {
      return { ok: false as const, error: '内容不是合法的 base64' };
    }
    if (buf.length > 30 * 1024 * 1024) return { ok: false as const, error: '太大了（>30MB）' };
    // 保留原文件名（截图一般叫 image.png），只清掉路径分隔和非法字符
    const safe = name.replace(/[\\/:*?"<>|]/g, '_').trim() || `clipboard${path.extname(name) || '.png'}`;
    const dir = path.join(studio.paths.transfersRoot, 'paste');
    try {
      fs.mkdirSync(dir, { recursive: true });
      const slot = path.join(dir, `paste-${Date.now()}`);
      fs.mkdirSync(slot, { recursive: true });
      const file = path.join(slot, safe);
      fs.writeFileSync(file, buf);
      allowedReadPaths.add(file);
      return { ok: true as const, data: file };
    } catch (e) {
      return { ok: false as const, error: (e as Error).message };
    }
  });

  // 复制附件里的图片到系统剪贴板（Ctrl+C 之后能贴到别的软件里）
  ipcMain.handle('studio:copy-image', async (event, p: unknown) => {
    if (!trusted(event.senderFrame?.url)) return { ok: false as const, error: '来源不受信任' };
    if (!studio) return { ok: false as const, error: '后端尚未启动' };
    const raw = typeof p === 'string' ? p : '';
    if (!raw) return { ok: false as const, error: '缺少路径' };
    let abs = path.resolve(raw);
    if (!fs.existsSync(abs)) {
      const cand = path.join(studio.paths.transfersRoot, raw);
      if (fs.existsSync(cand)) abs = cand;
    }
    if (!IMAGE_MIME[path.extname(abs).toLowerCase()]) return { ok: false as const, error: '只有图片能写进剪贴板，文件请复制路径' };
    if (!allowedReadPaths.has(abs)) {
      const rel = path.relative(studio.paths.dataDir, abs);
      if (rel.startsWith('..') || path.isAbsolute(rel)) return { ok: false as const, error: '这个文件没有授权读取' };
    }
    const img = nativeImage.createFromPath(abs);
    if (img.isEmpty()) return { ok: false as const, error: '图片读不出来' };
    clipboard.writeImage(img);
    return { ok: true as const, data: null };
  });

  ipcMain.handle('studio:call', async (event, method: unknown, args: unknown) => {    if (!studio) return { ok: false as const, error: '后端尚未启动' };
    if (!trusted(event.senderFrame?.url)) return { ok: false as const, error: '来源不受信任' };
    if (typeof method !== 'string' || !METHODS.has(method as ApiMethod)) return { ok: false as const, error: `未知方法：${String(method)}` };
    try {
      const data = await studio.handle(method as ApiMethod, Array.isArray(args) ? args : []);
      return { ok: true as const, data };
    } catch (e) {
      return { ok: false as const, error: (e as Error).message };
    }
  });

  if (HEADLESS && !SHOT) {
    const views = studio.views();
    const s = studio.settings.get();
    console.log(JSON.stringify({
      headless: true,
      dataDir: studio.paths.dataDir,
      agents: views.map((v) => ({ id: v.id, name: v.name, status: v.status, access: ACCESS_LABELS[v.access], hidden: v.hidden === true })),
      automationRunning: studio.automation.running,
      orchestratorError: studio.orchestratorError,
      plugins: studio.plugins.list().map((p) => ({ id: p.id, kind: p.kind, enabled: p.enabled })),
      channels: (await studio.handle('channels.list' as ApiMethod).catch((e) => ({ error: (e as Error).message }))),
      pipeline: await studio.handle('pipeline.status' as ApiMethod).then((v) => {
        const pv = v as { outcome: string; stages?: unknown[]; error?: string };
        return { outcome: pv.outcome, stages: pv.stages?.length ?? 0, error: pv.error };
      }).catch((e) => ({ error: (e as Error).message })),
      brainConfigured: Boolean(s.directBaseUrl && s.directModel),
    }, null, 2));
    await studio.close();
    studio = null;
    app.quit();
    return;
  }
  if (SHOT) {
    await createWindow(!process.argv.includes('--visible-shot'));
    if (process.argv.includes('--visible-shot')) win!.show();
    win!.setContentSize(1500, 940);
    await new Promise((r) => setTimeout(r, 16_000));
    const demoMenu = process.argv.find((a) => a.startsWith('--demo-menu'));
    if (demoMenu) {
      await win!.webContents.executeJavaScript(`(() => {
        const el = document.querySelector('.conv-item');
        if (!el) return false;
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 50, clientY: r.top + 18 }));
        return true;
      })()`);
      await new Promise((r) => setTimeout(r, 900));
      if (demoMenu.includes('=') && demoMenu.split('=')[1] === 'move') {
        const target = await win!.webContents.executeJavaScript(`(() => {
          const items = [...document.querySelectorAll('[class*="menu-item"]')];
          const el = items.find((x) => (x.textContent || '').trim().startsWith('移动到'));
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        })()`);
        if (target) {
          win!.webContents.sendInputEvent({ type: 'mouseMove', x: target.x, y: target.y });
          await new Promise((r) => setTimeout(r, 700));
          win!.webContents.sendInputEvent({ type: 'mouseMove', x: target.x + 40, y: target.y + 6 });
          await new Promise((r) => setTimeout(r, 700));
        }
      }
      if (demoMenu.includes('=') && demoMenu.split('=')[1] === 'delete') {
        const target = await win!.webContents.executeJavaScript(`(() => {
          const items = [...document.querySelectorAll('[class*="menu-item"]')];
          const del = items.find((el) => (el.textContent || '').trim().includes('删除'));
          if (!del) return null;
          const r = del.getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        })()`);
        if (target) {
          win!.webContents.sendInputEvent({ type: 'mouseDown', x: target.x, y: target.y, button: 'left', clickCount: 1 });
          win!.webContents.sendInputEvent({ type: 'mouseUp', x: target.x, y: target.y, button: 'left', clickCount: 1 });
        }
        await new Promise((r) => setTimeout(r, 900));
      }
    }
    if (process.argv.includes('--demo-run')) {
      await win!.webContents.executeJavaScript(`(() => {
        const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('运行工作流'));
        if (!b) return false;
        b.click();
        return true;
      })()`);
      await new Promise((r) => setTimeout(r, 2500));
      const txt = await win!.webContents.executeJavaScript(`document.body.innerText.replace(/\\s+/g, ' ').slice(0, 400)`);
      console.log(`bodyText: ${String(txt)}`);
    }
    // 自检：造一个"建助手"审批，用来看弹窗里的接口/模型选择长什么样
    const demoSetup = process.argv.find((a) => a.startsWith('--demo-agent-setup='))?.slice('--demo-agent-setup='.length);
    if (demoSetup && studio) {
      const target = studio.agents.list()[0];
      if (!target) console.log('demo-agent-setup: 没有助手');
      else {
        const s = studio.settings.get();
        void studio.attention.requestApproval({
          agentId: target.id,
          turnId: 'demo',
          kind: 'command',
          command: 'create_agent 策划',
          reason: '新建助手「策划」，岗位：把模糊想法拆成可验收的玩法条目、写清楚每个关卡的通关条件',
          ownerOnly: false,
          setup: {
            profiles: s.directProfiles.map((p) => ({ id: p.id, name: p.name, model: p.model })),
            defaultProfile: s.activeDirectProfile || s.directProfiles[0]?.id || '',
            defaultModel: s.defaultModel || '',
          },
        });
        console.log(`demo-agent-setup: 已给 ${target.name} 挂上审批`);
      }
    }
    if (process.argv.includes('--demo-mcp')) {
      try {
        const cfgPath = path.join(studio!.paths.dataDir, 'browser-mcp.json');
        const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> };
        const srv = cfg.mcpServers.studio_browser;
        const child = spawn(srv.command, srv.args, { env: { ...process.env, ...srv.env }, stdio: ['pipe', 'pipe', 'pipe'] });
        let buf = '';
        const outs: string[] = [];
        child.stdout!.on('data', (d: Buffer) => {
          buf += d.toString('utf8');
          let i: number;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (line) outs.push(line);
          }
        });
        child.stderr!.on('data', (d: Buffer) => outs.push(`ERR ${d.toString('utf8').slice(0, 200)}`));
        const send = (o: unknown) => child.stdin!.write(`${JSON.stringify(o)}\n`);
        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
        send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {} } });
        await wait(400);
        send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
        await wait(400);
        send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'browser_open', arguments: { url: 'https://example.com' } } });
        await wait(3500);
        send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'browser_snapshot', arguments: {} } });
        await wait(2500);
        send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'browser_eval', arguments: { code: '1' } } });
        await wait(2000);
        console.log(`mcp: ${outs.map((o) => o.slice(0, 260)).join(' || ')}`);
        child.kill();
      } catch (e) {
        console.log(`mcp ERR ${(e as Error).message}`);
      }
    }
    if (process.argv.includes('--demo-browser')) {
      try {
        const opened = await browserExec.exec('open', { url: 'https://example.com' }, 20_000);
        console.log(`browser open: ${String(opened)}`);
        const snap = await browserExec.exec('snapshot', {}, 15_000);
        console.log(`browser snapshot: ${String(snap).slice(0, 220).replace(/\n/g, ' | ')}`);
        const read = await browserExec.exec('read', {}, 15_000);
        console.log(`browser read: ${String(read).slice(0, 160).replace(/\n/g, ' ')}`);
        const clicked = await browserExec.exec('click', { ref: '0' }, 15_000);
        console.log(`browser click: ${String(clicked)}`);
        const shot = await browserExec.exec('screenshot', {}, 20_000);
        console.log(`browser shot: ${String(shot)}`);
        await new Promise((r) => setTimeout(r, 1500));
      } catch (e) {
        console.log(`browser ERR ${(e as Error).message}`);
      }
    }
    // --demo-eval-b64：自检脚本走 base64，避免带空格/引号的 JS 被命令行拆散
    const evalB64 = process.argv.find((a) => a.startsWith('--demo-eval-b64='))?.slice('--demo-eval-b64='.length);
    const evalJs = evalB64
      ? Buffer.from(evalB64, 'base64').toString('utf8')
      : process.argv.find((a) => a.startsWith('--demo-eval='))?.slice('--demo-eval='.length);
    if (evalJs) {
      const out = await win!.webContents.executeJavaScript(`(() => { try { return (${evalJs}); } catch (e) { return 'ERR ' + e.message; } })()`);
      console.log(`eval: ${typeof out === 'string' ? out.slice(0, 1600) : JSON.stringify(out).slice(0, 1600)}`);
    }
    const clickSel = process.argv.find((a) => a.startsWith('--demo-click='))?.slice('--demo-click='.length);
    if (clickSel) {
      const target = await win!.webContents.executeJavaScript(`(() => {
        const el = document.querySelector(${JSON.stringify(clickSel)});
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`);
      if (target) {
        win!.webContents.sendInputEvent({ type: 'mouseDown', x: target.x, y: target.y, button: 'left', clickCount: 1 });
        win!.webContents.sendInputEvent({ type: 'mouseUp', x: target.x, y: target.y, button: 'left', clickCount: 1 });
        await new Promise((r) => setTimeout(r, 1000));
        const now = await win!.webContents.executeJavaScript(`document.body.innerText.replace(/\\s+/g, ' ').slice(0, 160)`);
        console.log(`clicked ${clickSel} at ${target.x},${target.y} -> ${String(now)}`);
      } else {
        console.log(`click target not found: ${clickSel}`);
      }
    }
    const img = await win!.webContents.capturePage();
    fs.writeFileSync(SHOT, img.toPNG());
    console.log(`screenshot: ${SHOT} ${img.getSize().width}x${img.getSize().height}`);
    await studio.close();
    studio = null;
    app.quit();
    return;
  }
  await createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    flushLogs();
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    setupAutoUpdate();
    bootstrap().catch((e) => {
      log(`[启动失败] ${(e as Error).stack ?? e}`);
      if (HEADLESS) {
        console.error(e);
        app.exit(1);
      }
    });
  });
  app.on('window-all-closed', () => {
    // mac 也一样：老板要的是「关窗口 = 结束」，不再留在后台跑助手
    if (!quitting) void gracefulQuit();
  });
  app.on('before-quit', (e) => {
    if (quitting) return;
    e.preventDefault();
    void gracefulQuit();
  });
  // mac 上被 kill / 关终端时也要走同一条收尾路径，别让子进程变成孤儿
  process.on('SIGINT', () => void gracefulQuit());
  process.on('SIGTERM', () => void gracefulQuit());
}

// 自动更新：只在打包版里跑；开发模式什么都不做。
// 更新地址：有 BOT_UPDATE_URL 就用它，否则用打包时写进 app-update.yml 的地址。签名校验由 electron-updater 做（Windows 用 latest.yml 的 sha512）。
function setupAutoUpdate() {
  if (!app.isPackaged) return;
  void (async () => {
    try {
      // electron-updater 是 CJS，且导出是 getter 定义的，ESM 动态 import 只能拿到 default，
      // 直接解构 autoUpdater 会是 undefined（0.1.6 安装版的日志里就是这个错）
      const mod = await import('electron-updater') as typeof import('electron-updater') & { default?: typeof import('electron-updater') };
      const autoUpdater = mod.autoUpdater ?? mod.default?.autoUpdater;
      if (!autoUpdater) throw new Error('electron-updater 没有导出 autoUpdater');
      autoUpdater.autoDownload = false; // 只提醒，不偷跑下载；老板点了再装
      autoUpdater.on('update-available', (info) => log(`[更新] 有新版本 ${info.version}，等待老板确认`));
      autoUpdater.on('update-downloaded', (info) => log(`[更新] 已下载 ${info.version}，下次重启生效`));
      autoUpdater.on('error', (e) => log(`[更新] 出错：${e.message}`));
      if (process.env.BOT_UPDATE_URL) {
        autoUpdater.setFeedURL({ provider: 'generic', url: process.env.BOT_UPDATE_URL, channel: 'latest' });
      }
      await autoUpdater.checkForUpdates();
      setInterval(() => void autoUpdater.checkForUpdates().catch(() => undefined), 4 * 3600_000);
    } catch (e) {
      log(`[更新] 模块加载失败：${(e as Error).message}`);
    }
  })();
}
