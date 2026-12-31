import { ApiError } from '../utils/errors.ts';
import { asRecord, readEnum, readString, readStringArray } from './common.ts';

/**
 * 大肥鱼学习助手的入参校验。
 *
 * 设计要点：
 * - 会话是无状态的：历史记录由前端回传，服务端只做截断与白名单过滤（不落库）。
 * - 当前题目上下文只用于构造提示词；考试模式下会主动剔掉「正确答案 / 解析」，
 *   避免把还没考完的答案交给模型。
 */

export const MAX_CHAT_MESSAGE = 800;
export const MAX_CHAT_HISTORY_TURNS = 10;
export const MAX_CHAT_HISTORY_CHARS = 6000;
export const MAX_CONTEXT_STEM = 1000;
export const MAX_CONTEXT_OPTIONS = 8;
export const MAX_CONTEXT_OPTION_TEXT = 300;

export const CHAT_MODES = ['none', 'practice', 'exam', 'review'] as const;
export type ChatMode = (typeof CHAT_MODES)[number];

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatOption {
  key: string;
  text: string;
}

export interface ChatQuestionContext {
  stem: string;
  type: string;
  subject: string;
  category: string;
  knowledgePoints: string[];
  options: ChatOption[];
  userAnswer: string[];
  answered: boolean;
  isCorrect: boolean | null;
  /** 非考试模式下才保留，用于让 AI 解释「为什么错」 */
  correctAnswer: string[];
  explanation: string;
}

export interface ChatInput {
  mode: ChatMode;
  message: string;
  history: ChatTurn[];
  context: ChatQuestionContext | null;
}

const QUESTION_TYPES = ['single', 'multiple', 'boolean', ''] as const;

function readOptions(raw: unknown): ChatOption[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatOption[] = [];
  for (const item of raw.slice(0, MAX_CONTEXT_OPTIONS)) {
    if (item === null || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const key = typeof record.key === 'string' ? record.key.trim().toUpperCase().slice(0, 2) : '';
    const text = typeof record.text === 'string' ? record.text.trim().slice(0, MAX_CONTEXT_OPTION_TEXT) : '';
    if (!key || !text) continue;
    out.push({ key, text });
  }
  // 排序保证同样内容构造出同样的提示词，便于命中缓存与复现问题
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

function readContext(raw: unknown, mode: ChatMode): ChatQuestionContext | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw ApiError.badRequest('context 必须是对象');
  const record = raw as Record<string, unknown>;
  const stem = readString(record, 'stem', { max: MAX_CONTEXT_STEM, label: '题干' });
  if (!stem) return null;

  const isExam = mode === 'exam';
  const type = readEnum(record, 'type', QUESTION_TYPES, { fallback: '', label: '题型' });
  const context: ChatQuestionContext = {
    stem,
    type,
    subject: readString(record, 'subject', { max: 60, label: '科目' }),
    category: readString(record, 'category', { max: 60, label: '分类' }),
    knowledgePoints: readStringArray(record, ['knowledgePoints'], { maxItems: 10, maxLength: 40, label: '知识点' }),
    options: readOptions(record.options),
    userAnswer: readStringArray(record, ['userAnswer'], { maxItems: MAX_CONTEXT_OPTIONS, maxLength: 4, label: '作答' }),
    answered: record.answered === true,
    isCorrect: typeof record.isCorrect === 'boolean' ? record.isCorrect : null,
    // 考试进行中一律不接收答案与解析，避免把答案交给模型后又被复述给考生
    correctAnswer: isExam
      ? []
      : readStringArray(record, ['correctAnswer'], { maxItems: MAX_CONTEXT_OPTIONS, maxLength: 4, label: '正确答案' }),
    explanation: isExam ? '' : readString(record, 'explanation', { max: 2000, label: '解析' }),
  };
  return context;
}

function readHistory(raw: unknown): ChatTurn[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw ApiError.badRequest('history 必须是数组');
  const turns: ChatTurn[] = [];
  let total = 0;
  // 只取最近 N 轮，且从严校验每条 role
  for (const item of raw.slice(-MAX_CHAT_HISTORY_TURNS)) {
    if (item === null || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const role = record.role === 'assistant' ? 'assistant' : record.role === 'user' ? 'user' : null;
    if (!role) continue;
    const content = typeof record.content === 'string' ? record.content.trim() : '';
    if (!content) continue;
    const clipped = content.slice(0, MAX_CHAT_MESSAGE);
    total += clipped.length;
    if (total > MAX_CHAT_HISTORY_CHARS) break;
    turns.push({ role, content: clipped });
  }
  return turns;
}

export function validateChatInput(raw: unknown): ChatInput {
  const body = asRecord(raw);
  const mode = readEnum(body, 'mode', CHAT_MODES, { fallback: 'none', label: '对话场景' });
  const message = readString(body, 'message', {
    required: true,
    min: 1,
    max: MAX_CHAT_MESSAGE,
    label: '提问内容',
  });
  return {
    mode,
    message,
    history: readHistory(body.history),
    context: readContext(body.context, mode),
  };
}
