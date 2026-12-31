import type { Router } from '../../router.ts';
import { ApiError } from '../../utils/errors.ts';
import { jsonOk } from '../../utils/response.ts';
import {
  D1_MEDIA_MAX_BYTES,
  R2_MEDIA_MAX_BYTES,
  deleteMedia,
  uploadMedia,
} from '../../services/media-service.ts';

export function registerAdminMediaRoutes(router: Router): void {
  router.post('/api/v1/admin/media', async (ctx) => {
    const contentType = ctx.req.headers.get('content-type') ?? '';
    if (!contentType.includes('multipart/form-data')) {
      throw ApiError.badRequest('请使用 multipart/form-data 上传图片');
    }
    const limit = ctx.env.R2 ? R2_MEDIA_MAX_BYTES : D1_MEDIA_MAX_BYTES;
    const declared = Number(ctx.req.headers.get('content-length') ?? 0);
    if (declared > limit + 2 * 1024 * 1024) {
      throw ApiError.payloadTooLarge('图片过大，请压缩后重试');
    }
    let form: FormData;
    try {
      form = await ctx.req.formData();
    } catch {
      throw ApiError.badRequest('图片上传解析失败');
    }
    const file = form.get('file');
    if (!(file instanceof File)) throw ApiError.badRequest('请选择要上传的图片');
    if (file.size > limit) throw ApiError.payloadTooLarge('图片过大，请压缩后重试');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await uploadMedia(ctx.env.DB, { R2: ctx.env.R2 }, ctx.user!, {
      name: file.name,
      bytes,
    });
    return jsonOk(result, {}, 201);
  }, {
    auth: true,
    admin: true,
    rateLimit: { key: 'media-upload', limit: 60, windowSeconds: 60 },
  });

  router.delete('/api/v1/admin/media/:id', async (ctx) => {
    const deleted = await deleteMedia(ctx.env.DB, { R2: ctx.env.R2 }, ctx.user!, ctx.params.id, ctx.ipHash ?? null);
    if (!deleted) throw ApiError.notFound('图片不存在');
    return jsonOk({ id: ctx.params.id, deleted: true });
  }, { auth: true, admin: true, rateLimit: { key: 'media-delete', limit: 30, windowSeconds: 60 } });
}
