import type { Router } from '../router.ts';
import { ApiError } from '../utils/errors.ts';
import { readMedia } from '../services/media-service.ts';

/**
 * 题目图片读取接口。
 * 使用私有长缓存 + ETag：同一张图在浏览器里只下载一次，后续刷新走 304。
 */
export function registerMediaRoutes(router: Router): void {
  router.get('/api/v1/media/:id', async (ctx) => {
    const media = await readMedia(ctx.env.DB, { R2: ctx.env.R2 }, ctx.params.id);
    if (!media) throw ApiError.notFound('图片不存在');
    const etag = `"${media.id}-${media.sizeBytes}"`;
    const headers = new Headers({
      'Content-Type': media.mime,
      'Content-Length': String(media.bytes.byteLength),
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(media.filename)}`,
      'Cache-Control': 'private, max-age=31536000, immutable',
      ETag: etag,
      'X-Content-Type-Options': 'nosniff',
    });
    if (ctx.req.headers.get('if-none-match') === etag) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(media.bytes, { status: 200, headers });
  }, { auth: true });
}
