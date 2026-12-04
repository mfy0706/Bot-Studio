// 文件传输：复制进共享目录，带清单（相对路径 + 大小 + sha256），接收方校验后才用。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { AttachmentMeta, TransferManifest } from '../shared/types.js';
import { newId, now } from '../shared/utils.js';
import type { Db } from './db.js';

const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.json': 'application/json', '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv',
  '.pdf': 'application/pdf', '.zip': 'application/zip',
};

function sha256(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export class Transfers {
  constructor(
    readonly root: string,
    private readonly db: Db,
    private readonly maxBytes = 200 * 1024 * 1024,
  ) {
    fs.mkdirSync(root, { recursive: true });
  }

  /** 导入文件：返回附件元数据（已带校验值） */
  importFiles(senderAgentId: string | undefined, files: string[]): AttachmentMeta[] {
    const out: AttachmentMeta[] = [];
    for (const f of files) {
      const abs = path.resolve(f);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`文件不存在：${abs}`);
      const size = fs.statSync(abs).size;
      if (size > this.maxBytes) throw new Error(`文件太大（${size} 字节，上限 ${this.maxBytes}）：${abs}`);
      const id = newId('file');
      const dest = path.join(this.root, id, path.basename(abs));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(abs, dest);
      out.push({
        id,
        name: path.basename(abs),
        relativePath: path.relative(this.root, dest).split(path.sep).join('/'),
        size,
        sha256: sha256(dest),
        mimeType: MIME[path.extname(abs).toLowerCase()],
      });
    }
    this.db.transact(() => {
      const manifest: TransferManifest = {
        version: 1,
        kind: 'message-transfer',
        id: newId('transfer'),
        senderAgentId,
        createdAt: now(),
        attachments: out,
      };
      this.db.run('INSERT INTO transfers (id, json, created_at) VALUES (?, ?, ?)', manifest.id, JSON.stringify(manifest), manifest.createdAt);
      this.db.dispatch('transfer', manifest.id, 'transfer-imported', { count: out.length, senderAgentId });
    });
    return out;
  }

  /** 校验并解析成绝对路径；校验不过返回 null */
  resolve(meta: AttachmentMeta): string | null {
    const abs = path.resolve(this.root, meta.relativePath);
    const rel = path.relative(this.root, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    if (!fs.existsSync(abs) || fs.statSync(abs).size !== meta.size) return null;
    if (sha256(abs) !== meta.sha256) return null;
    return abs;
  }

  list(): TransferManifest[] {
    return this.db.all<{ json: string }>('SELECT json FROM transfers ORDER BY created_at DESC LIMIT 100').map((r) => JSON.parse(r.json) as TransferManifest);
  }
}
