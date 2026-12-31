import type { Router } from '../router.ts';
import { ApiError } from '../utils/errors.ts';
import { jsonOk } from '../utils/response.ts';
import { readJsonBody } from '../utils/http.ts';
import { loadConfig } from '../utils/config.ts';
import { formatDate, nowMs } from '../utils/time.ts';
import { logInfo } from '../utils/logger.ts';
import { peekChatQuota } from '../repositories/chat-repo.ts';
import { validateChatInput } from '../validators/companion.ts';
import { chatWithCompanion, getCompanionAvailability } from '../services/companion-service.ts';

/**
 * 学习助手（大肥鱼）路由。
 *
 * 注意：这里是**面向普通用户**的 AI 入口，与 /admin/ai/* 的管理端出题接口完全分离，
 * 只在服务端持有 API Key，前端永远拿不到密钥。
 */
export function registerCompanionRoutes(router: Router): void {
  /** 查询可用状态与今日剩余次数（前端据 enabled 决定是否显示挂件）。 */
  router.get(
    '/api/v1/ai/companion',
    async (ctx) => {
      const config = loadConfig(ctx.env);
      const availability = await getCompanionAvailability(ctx.env.DB, config);
      const day = formatDate(nowMs(), config.tzOffset);
      const used = await peekChatQuota(ctx.env.DB, ctx.user!.id, day);
      return jsonOk({
        ...availability,
        used,
        remaining: Math.max(0, config.aiChatDailyLimit - used),
        day,
      });
    },
    { auth: true },
  );

  /** 一问一答。会话无状态：历史由前端回传，服务端只做截断。 */
  router.post(
    '/api/v1/ai/chat',
    async (ctx) => {
      const config = loadConfig(ctx.env);
      if (!ctx.user) throw ApiError.unauthorized();
      const body = await readJsonBody<unknown>(ctx.req, 24_000);
      const input = validateChatInput(body);
      const day = formatDate(nowMs(), config.tzOffset);
      const result = await chatWithCompanion(ctx.env.DB, config, ctx.user, input, day);
      logInfo('ai_chat', {
        requestId: ctx.requestId,
        userId: ctx.user.id,
        mode: input.mode,
        hasContext: Boolean(input.context),
        turns: input.history.length,
        // 键名避开 logger 的敏感词规则（token 会被脱敏），这里用 usage 累积 token 数
        usage: result.usage.totalTokens,
      });
      return jsonOk(result);
    },
    { auth: true, rateLimit: { key: 'ai-chat', limit: 20, windowSeconds: 300 } },
  );
}
