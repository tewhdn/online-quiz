import { ApiError } from '../utils/errors.ts';

/**
 * AI 助手每日用量的数据访问层。
 *
 * 只存「条数 + token 数」，不存任何对话内容——聊天记录仅存在于浏览器内存中，
 * 这样即使数据库泄露也无法还原用户问了什么。
 */

export interface ChatQuota {
  used: number;
  limit: number;
  remaining: number;
}

function toQuota(used: number, limit: number): ChatQuota {
  return { used, limit, remaining: Math.max(0, limit - used) };
}

/**
 * 原子占用一次对话额度。
 *
 * 单条 UPSERT + RETURNING 把「读计数 + 判断 + 自增」合并成一次往返：
 * - 首次对话：INSERT 成功，messages = 1
 * - 后续对话：DO UPDATE 自增；`WHERE ai_chat_usage.messages < ?` 让超限时
 *   既不写库也不返回行（`.first()` 得到 null），因此不会越限累加。
 *
 * 注意：D1 中 RETURNING 必须用 `.first()` 读取，`.run()` 拿不到结果。
 */
export async function consumeChatQuota(
  db: D1Database,
  userId: string,
  day: string,
  limit: number,
  now: number,
): Promise<ChatQuota> {
  const row = await db
    .prepare(
      `INSERT INTO ai_chat_usage (user_id, day, messages, total_tokens, updated_at)
       VALUES (?, ?, 1, 0, ?)
       ON CONFLICT(user_id, day) DO UPDATE SET
         messages = ai_chat_usage.messages + 1,
         updated_at = excluded.updated_at
       WHERE ai_chat_usage.messages < ?
       RETURNING messages`,
    )
    .bind(userId, day, now, limit)
    .first<{ messages: number }>();

  if (!row) {
    const used = await peekChatQuota(db, userId, day);
    throw new ApiError(429, 'CHAT_QUOTA_EXCEEDED', `今天的对话次数已用完（每天 ${limit} 条），明天再来找大肥鱼吧`, {
      limit,
      used,
      remaining: 0,
    });
  }
  return toQuota(row.messages, limit);
}

/** 归还一次额度（DeepSeek 调用失败时不应当消耗用户次数）。 */
export async function releaseChatQuota(db: D1Database, userId: string, day: string, now: number): Promise<void> {
  await db
    .prepare(
      `UPDATE ai_chat_usage
       SET messages = CASE WHEN messages > 0 THEN messages - 1 ELSE 0 END, updated_at = ?
       WHERE user_id = ? AND day = ?`,
    )
    .bind(now, userId, day)
    .run();
}

/** 累计 token 用量（仅用于成本统计）。 */
export async function addChatTokens(
  db: D1Database,
  userId: string,
  day: string,
  tokens: number,
  now: number,
): Promise<void> {
  if (!Number.isFinite(tokens) || tokens <= 0) return;
  await db
    .prepare(
      `INSERT INTO ai_chat_usage (user_id, day, messages, total_tokens, updated_at)
       VALUES (?, ?, 0, ?, ?)
       ON CONFLICT(user_id, day) DO UPDATE SET
         total_tokens = ai_chat_usage.total_tokens + excluded.total_tokens,
         updated_at = excluded.updated_at`,
    )
    .bind(userId, day, Math.floor(tokens), now)
    .run();
}

/** 只读查询当天已用条数。 */
export async function peekChatQuota(db: D1Database, userId: string, day: string): Promise<number> {
  const row = await db
    .prepare('SELECT messages FROM ai_chat_usage WHERE user_id = ? AND day = ?')
    .bind(userId, day)
    .first<{ messages: number }>();
  return row?.messages ?? 0;
}

export interface ChatUsageStats {
  todayMessages: number;
  todayTokens: number;
  last7Days: Array<{ day: string; messages: number; totalTokens: number }>;
}

/** 管理端：最近 7 天对话用量（不区分用户）。 */
export async function chatUsageStats(db: D1Database, sinceDay: string): Promise<ChatUsageStats> {
  const rows = await db
    .prepare(
      `SELECT day, SUM(messages) AS messages, SUM(total_tokens) AS tokens
       FROM ai_chat_usage WHERE day >= ? GROUP BY day ORDER BY day ASC`,
    )
    .bind(sinceDay)
    .all<{ day: string; messages: number | null; tokens: number | null }>();
  const list = (rows.results ?? []).map((row) => ({
    day: row.day,
    messages: row.messages ?? 0,
    totalTokens: row.tokens ?? 0,
  }));
  const last = list[list.length - 1];
  return {
    todayMessages: last?.messages ?? 0,
    todayTokens: last?.totalTokens ?? 0,
    last7Days: list,
  };
}
