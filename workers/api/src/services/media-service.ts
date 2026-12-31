import type { AuthUser } from '../types/env.ts';
import { ApiError } from '../utils/errors.ts';
import { newId, bytesToBase64, base64ToBytes } from '../utils/id.ts';
import { writeAudit } from '../repositories/content-repo.ts';
import { logWarn } from '../utils/logger.ts';

export const MEDIA_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'] as const;
export type MediaMime = (typeof MEDIA_MIME_TYPES)[number];

/** D1 未绑定 R2 时的单张上限：base64 后仍能放进一个 D1 行。 */
export const D1_MEDIA_MAX_BYTES = 700_000;
/** 绑定 R2 时的单张上限；前端会先压缩，通常远小于此值。 */
export const R2_MEDIA_MAX_BYTES = 8 * 1024 * 1024;

export interface MediaView {
  id: string;
  url: string;
  filename: string;
  mime: MediaMime;
  sizeBytes: number;
  width: number | null;
  height: number | null;
}

export interface UploadedMediaFile {
  name: string;
  bytes: Uint8Array;
}

interface MediaRow {
  id: string;
  filename: string;
  mime: string;
  size_bytes: number;
  storage: 'd1' | 'r2';
  r2_key: string | null;
  data_base64: string | null;
  created_at: number;
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
}

/** 只信文件内容，不信扩展名或浏览器上报的 MIME。 */
export function sniffImageMime(bytes: Uint8Array): MediaMime | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png';
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  const gif = ascii(bytes, 0, 6);
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
  if (ascii(bytes, 4, 8) === 'ftyp') {
    const brand = ascii(bytes, 8, 12);
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    const end = Math.min(bytes.length, 64);
    if (bytes.subarray(8, end).some((_, index) => {
      const offset = index * 4 + 8;
      return offset + 4 <= end && ascii(bytes, offset, offset + 4) === 'avif';
    })) return 'image/avif';
  }
  return null;
}

function sanitizeName(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? 'image').replace(/[^\p{L}\p{N}._-]/gu, '_');
  return base.slice(0, 120) || 'image';
}

function mediaUrl(id: string): string {
  return `/api/v1/media/${encodeURIComponent(id)}`;
}

async function readRow(db: D1Database, id: string): Promise<MediaRow | null> {
  return db
    .prepare(
      `SELECT id, filename, mime, size_bytes, storage, r2_key, data_base64, created_at
       FROM media_assets WHERE id = ?`,
    )
    .bind(id)
    .first<MediaRow>();
}

export async function uploadMedia(
  db: D1Database,
  env: { R2?: R2Bucket },
  admin: AuthUser,
  file: UploadedMediaFile,
  now = Date.now(),
): Promise<MediaView> {
  const bytes = file.bytes;
  if (bytes.byteLength === 0) throw ApiError.badRequest('图片为空');
  const mime = sniffImageMime(bytes);
  if (!mime) {
    throw ApiError.badRequest('只支持 PNG、JPEG、WebP、GIF、AVIF 图片，且不能上传 SVG');
  }

  const canUseR2 = Boolean(env.R2);
  const limit = canUseR2 ? R2_MEDIA_MAX_BYTES : D1_MEDIA_MAX_BYTES;
  if (bytes.byteLength > limit) {
    const mb = (limit / 1024 / 1024).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    throw ApiError.payloadTooLarge(`图片不能超过 ${mb} MB，请压缩后重试`);
  }

  const id = newId('img');
  const filename = sanitizeName(file.name);
  let storage: 'd1' | 'r2' = 'd1';
  let r2Key: string | null = null;
  let dataBase64: string | null = null;

  if (env.R2) {
    r2Key = `media/${id}/${filename}`;
    try {
      await env.R2.put(r2Key, bytes, {
        httpMetadata: { contentType: mime, cacheControl: 'private, max-age=31536000, immutable' },
        customMetadata: { uploadedBy: admin.id },
      });
      storage = 'r2';
    } catch (error) {
      logWarn('media_r2_upload_failed', { message: error instanceof Error ? error.message : 'unknown' });
      r2Key = null;
      if (bytes.byteLength > D1_MEDIA_MAX_BYTES) {
        throw ApiError.serviceUnavailable('图片存储暂时不可用，请压缩图片后重试');
      }
    }
  }

  if (storage === 'd1') dataBase64 = bytesToBase64(bytes);

  try {
    await db
      .prepare(
        `INSERT INTO media_assets
           (id, filename, mime, size_bytes, storage, r2_key, data_base64, width, height, alt_text, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
      )
      .bind(id, filename, mime, bytes.byteLength, storage, r2Key, dataBase64, admin.id, now)
      .run();
    await writeAudit(db, {
      id: newId('log'),
      adminId: admin.id,
      action: 'media.upload',
      targetType: 'media',
      targetId: id,
      detail: { filename, mime, sizeBytes: bytes.byteLength, storage },
      ipHash: null,
      now,
    });
  } catch (error) {
    if (env.R2 && r2Key) {
      try {
        await env.R2.delete(r2Key);
      } catch {
        // 元数据写入失败时尽力清理 R2，不掩盖原始错误
      }
    }
    throw error;
  }

  return {
    id,
    url: mediaUrl(id),
    filename,
    mime,
    sizeBytes: bytes.byteLength,
    width: null,
    height: null,
  };
}

export interface MediaFile {
  id: string;
  filename: string;
  mime: string;
  sizeBytes: number;
  createdAt: number;
  bytes: Uint8Array;
}

export async function readMedia(db: D1Database, env: { R2?: R2Bucket }, id: string): Promise<MediaFile | null> {
  const row = await readRow(db, id);
  if (!row) return null;
  let bytes: Uint8Array | null = null;
  if (row.storage === 'r2' && env.R2 && row.r2_key) {
    const object = await env.R2.get(row.r2_key);
    if (object) bytes = new Uint8Array(await object.arrayBuffer());
  }
  if (!bytes && row.data_base64) bytes = base64ToBytes(row.data_base64);
  if (!bytes) return null;
  return {
    id: row.id,
    filename: row.filename,
    mime: row.mime,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at,
    bytes,
  };
}

export async function deleteMedia(
  db: D1Database,
  env: { R2?: R2Bucket },
  admin: AuthUser,
  id: string,
  ipHash: string | null,
  now = Date.now(),
): Promise<boolean> {
  const row = await readRow(db, id);
  if (!row) return false;
  await db.prepare('DELETE FROM media_assets WHERE id = ?').bind(id).run();
  if (row.storage === 'r2' && row.r2_key && env.R2) {
    try {
      await env.R2.delete(row.r2_key);
    } catch {
      logWarn('media_r2_delete_failed', { id });
    }
  }
  await writeAudit(db, {
    id: newId('log'),
    adminId: admin.id,
    action: 'media.delete',
    targetType: 'media',
    targetId: id,
    detail: { filename: row.filename },
    ipHash,
    now,
  });
  return true;
}
