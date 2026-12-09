// 本机已装工具的定位：只认磁盘上真实存在的文件，不猜。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const exists = (p: string) => {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
};

function* lnkTargets(pattern: RegExp): Generator<string> {
  const dirs = [
    path.join(process.env.PROGRAMDATA ?? 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join('C:\\Users', 'Public', 'Desktop'),
    path.join(os.homedir(), 'Desktop'),
  ];
  for (const d of dirs) {
    if (!exists(d)) continue;
    let files: string[] = [];
    try {
      files = fs.readdirSync(d, { recursive: true } as never).map(String).filter((f) => /\.lnk$/i.test(f)).map((f) => path.join(d, f));
    } catch {
      continue;
    }
    for (const f of files) {
      let b: Buffer;
      try {
        b = fs.readFileSync(f);
      } catch {
        continue;
      }
      const ascii = b.toString('latin1').match(/[A-Za-z]:\\[^\x00"<>|*?]{3,200}?\.exe/g) ?? [];
      const utf16 = b.toString('utf16le').match(/[A-Za-z]:\\[^\x00"<>|*?]{3,200}?\.exe/g) ?? [];
      for (const m of [...ascii, ...utf16]) if (pattern.test(m)) yield m;
    }
  }
}

export interface WorkBuddyInstall {
  root: string;
  cli: string;
  node: string;
  /** cli 本身就是可执行文件（独立 codebuddy.exe），不用 node 去跑 */
  standalone?: boolean;
}

/** 独立的 CodeBuddy CLI（自己单独装的 codebuddy.exe），不是 WorkBuddy 桌面版里那份 lite 脚本 */
function findCodeBuddyExe(): string | null {
  const names = ['codebuddy.exe', 'codebuddy.cmd', 'codebuddy'];
  const env = process.env.BOT_WORKBUDDY_EXE || process.env.BOT_CODEBUDDY_EXE;
  if (env && exists(env)) return env;
  const localBin = path.join(os.homedir(), 'AppData', 'Local', 'codebuddy', 'bin');
  for (const n of names) {
    const p = path.join(localBin, n);
    if (exists(p)) return p;
  }
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const n of names) {
      const p = path.join(dir, n);
      if (exists(p)) return p;
    }
  }
  return null;
}

export function findWorkBuddy(): WorkBuddyInstall | null {
  // 先认自己装的独立 CodeBuddy CLI：它是完整版，-p/--output-format/--resume/--acp 都有
  const standalone = findCodeBuddyExe();
  if (standalone) return { root: path.dirname(standalone), cli: standalone, node: '', standalone: true };
  const roots = [
    process.env.BOT_WORKBUDDY_DIR,
    'D:\\WorkBuddy',
    'C:\\Program Files\\WorkBuddy',
    path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'WorkBuddy'),
    'E:\\WorkBuddy',
    ...[...lnkTargets(/WorkBuddy\.exe$/i)].map((p) => path.dirname(p)),
  ].filter((x): x is string => Boolean(x));
  for (const root of [...new Set(roots)]) {
    const cliDir = path.join(root, 'resources', 'app.asar.unpacked', 'cli');
    const cli = ['dist/codebuddy-lite-wb.mjs', 'dist/codebuddy.js', 'dist/codebuddy'].map((p) => path.join(cliDir, p)).find(exists);
    if (!cli) continue;
    let node = 'node';
    const versionsDir = path.join(os.homedir(), '.workbuddy', 'binaries', 'node', 'versions');
    if (exists(versionsDir)) {
      const v = fs.readdirSync(versionsDir).sort().at(-1);
      const cand = v ? path.join(versionsDir, v, 'node.exe') : '';
      if (cand && exists(cand)) node = cand;
    }
    return { root, cli, node };
  }
  return null;
}

export function findQwenWorkCli(): string | null {
  if (process.env.BOT_QWENWORK_CLI && exists(process.env.BOT_QWENWORK_CLI)) return process.env.BOT_QWENWORK_CLI;
  const roots = [
    path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'QwenWorkCN'),
    'C:\\Program Files\\QwenWorkCN',
    'D:\\QwenWorkCN',
    'E:\\QwenWorkCN',
    ...[...lnkTargets(/QwenWorkCN\\Launcher\.exe$/i)].map((p) => path.dirname(p)),
  ];
  for (const root of [...new Set(roots)]) {
    if (!exists(root)) continue;
    const direct = path.join(root, 'resources', 'bin', 'qoderclicn.exe');
    if (exists(direct)) return direct;
    const versions = fs.readdirSync(root).filter((d) => /^\d+\.\d+/.test(d)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    for (const v of [...versions].reverse()) {
      const p = path.join(root, v, 'resources', 'bin', 'qoderclicn.exe');
      if (exists(p)) return p;
    }
  }
  return null;
}

export function findTrae(): string | null {
  const roots = ['D:\\Trae CN', 'C:\\Program Files\\Trae CN', path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Trae CN'), ...[...lnkTargets(/Trae CN\.exe$/i)]];
  for (const r of roots) if (r && exists(r)) return r;
  return null;
}

/** 通用：某命令在不在 PATH */
export function findTraeCli(root: string): string | null {
  const p = path.join(root, 'bin', 'trae-cn.cmd');
  return exists(p) ? p : null;
}

/**
 * 官方 TRAE CLI（traecli，独立于 IDE）。安装脚本放在 ~/.local/bin（官方文档），也可能在 PATH。
 * 这里只认磁盘上真实存在的文件；PATH 查找由运行时的 spawn 兜底。
 */
export function findTraeCliExe(): string | null {
  if (process.env.BOT_TRAECLI_EXE && exists(process.env.BOT_TRAECLI_EXE)) return process.env.BOT_TRAECLI_EXE;
  const home = os.homedir();
  const localApp = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
  // 官方安装器默认装到 %LOCALAPPDATA%\Programs\TraeCLI\bin，并生成 traecli.cmd（真身 traex.exe）。
  // 它还会改用户 PATH，但 Electron 已经启动时拿不到新 PATH，所以这里直接按默认位置找。
  const known = [
    path.join(localApp, 'Programs', 'TraeCLI', 'bin', 'traecli.cmd'),
    path.join(localApp, 'Programs', 'TraeCLI', 'bin', 'traex.exe'),
    path.join(home, '.local', 'bin', 'traecli.exe'),
    path.join(home, '.local', 'bin', 'traecli.cmd'),
    path.join(home, '.local', 'bin', 'traecli'),
  ];
  for (const p of known) if (exists(p)) return p;
  // 老板可能把安装目录改到别的盘（官方脚本支持 TRAECLI_INSTALL_DIR / TRAECLI_STATE_DIR），这两个变量也要认
  const customDirs = [
    process.env.TRAECLI_INSTALL_DIR,
    process.env.TRAECLI_STATE_DIR,
    process.env.TRAECLI_INSTALL_DIR ? path.join(process.env.TRAECLI_INSTALL_DIR, 'bin') : undefined,
    process.env.TRAECLI_STATE_DIR ? path.join(process.env.TRAECLI_STATE_DIR, 'bin') : undefined,
    path.join(localApp, 'TraeCLI', 'bin'),
  ].filter((x): x is string => Boolean(x));
  for (const dir of customDirs) {
    for (const name of ['traecli.cmd', 'traecli.exe', 'traex.exe']) {
      const p = path.join(dir, name);
      if (exists(p)) return p;
    }
  }
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const name of ['traecli.exe', 'traecli.cmd', 'traecli']) {
      const p = path.join(dir.trim(), name);
      if (dir.trim() && exists(p)) return p;
    }
  }
  return null;
}

export const TRAE_CLI_INSTALL_HINT = 'TRAE CLI 未安装。点上面的「安装 TRAE CLI」会自动跑官方脚本，装完点「去登录」。';
