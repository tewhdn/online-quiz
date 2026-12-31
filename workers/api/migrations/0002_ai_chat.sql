-- ============================================================================
-- 大肥鱼 AI 学习助手 · 对话用量
-- 数据库：Cloudflare D1 (SQLite)
-- 说明：
--   * 本表只记录「每日对话条数」与「token 用量」，不保存任何聊天内容。
--   * 主键 (user_id, day) 让每日配额可以用单条 UPSERT + RETURNING 原子占用。
--   * day 为按 TZ_OFFSET_MINUTES 换算后的本地日期（yyyy-MM-dd）。
-- ============================================================================

CREATE TABLE IF NOT EXISTS ai_chat_usage (
  user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  day          TEXT NOT NULL,
  messages     INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, day)
);

CREATE INDEX IF NOT EXISTS idx_ai_chat_usage_day ON ai_chat_usage (day);
