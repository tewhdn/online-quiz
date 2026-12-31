import type { PracticeSessionView, PracticeStartResult } from '../types';

/**
 * 练习刚开始时的会话快照。
 * 只在内存中保留到进入答题页的那一刻，避免 start 成功后立刻再发一次 GET。
 */
const cache = new Map<string, PracticeSessionView>();

export function cachePracticeSession(result: PracticeStartResult, mode: string): void {
  cache.set(result.sessionId, {
    session: {
      id: result.sessionId,
      mode,
      totalQuestions: result.total,
      answeredCount: 0,
      correctCount: 0,
      status: 'active',
      startedAt: Date.now(),
      finishedAt: null,
    },
    questions: result.questions,
    keys: result.keys ?? [],
    answers: [],
  });
}

export function takeCachedPracticeSession(sessionId: string): PracticeSessionView | null {
  const cached = cache.get(sessionId);
  if (!cached) return null;
  cache.delete(sessionId);
  return cached;
}
