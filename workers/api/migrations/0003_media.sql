-- ============================================================================
-- 题目图片资源
-- 说明：
--   * 题目仍以文本保存，题干/选项/解析中通过 ![alt](/api/v1/media/<id>) 引用图片。
--   * 绑定 R2 时二进制保存在 R2；未绑定时退回 D1（base64，单张限制更小）。
--   * 图片需要登录后读取，按 ID 不可变，适合私有长缓存。
-- ============================================================================

CREATE TABLE IF NOT EXISTS media_assets (
  id          TEXT PRIMARY KEY,
  filename    TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size_bytes  INTEGER NOT NULL,
  storage     TEXT NOT NULL CHECK (storage IN ('d1', 'r2')),
  r2_key      TEXT,
  data_base64 TEXT,
  width       INTEGER,
  height      INTEGER,
  alt_text    TEXT,
  created_by  TEXT,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_assets_created_at ON media_assets (created_at);
