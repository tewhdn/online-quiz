import { assertWithinRateLimit, hitRateLimit, rateLimitBatchStatements } from '../repositories/content-repo.ts';
import { nowMs } from '../utils/time.ts';
import type { Env } from '../types/env.ts';

/**
 * 分级限流：未登录按 IP，登录后按用户 + IP，避免单一维度被绕过。
 * 返回值用于测试断言。
 */
export async function enforceRateLimit(
  env: Env,
  key: string,
  limit: number,
  windowSeconds: number,
  identity: string,
): Promise<void> {
  const result = await hitRateLimit(env.DB, `rl:${key}:${identity}`, limit, windowSeconds, nowMs());
  assertWithinRateLimit(result);
}

/**
 * 供热点接口把限流并进业务读取的同一个 D1 batch 使用。
 * statements 需放在 batch 最前面：读取旧计数 → 自增；check 用旧计数判断是否超限。
 */
export interface RateLimitProbe {
  statements: D1PreparedStatement[];
  check(oldRow: { count: number; window_start: number } | null): void;
}

export function createRateLimitProbe(
  env: Env,
  key: string,
  limit: number,
  windowSeconds: number,
  identity: string,
): RateLimitProbe {
  const now = nowMs();
  const { statements, windowMs, windowStart } = rateLimitBatchStatements(
    env.DB,
    `rl:${key}:${identity}`,
    windowSeconds,
    now,
  );
  return {
    statements,
    check(oldRow) {
      const count = (oldRow && oldRow.window_start === windowStart ? oldRow.count : 0) + 1;
      assertWithinRateLimit({
        allowed: count <= limit,
        count,
        limit,
        retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (now - windowStart)) / 1000)),
      });
    },
  };
}
