/**
 * DeepSeek Chat Completions 客户端。
 *
 * 抽成独立模块的原因：AI 出题（ai-service）与学习助手对话（companion-service）
 * 都需要同一套「Key 校验 + 超时 + 错误映射」，避免两份实现漂移。
 *
 * 约定：本模块只负责「把消息发出去、把文本拿回来」，
 * 不做任何业务校验，也不记录 prompt 内容（避免用户输入进入日志）。
 */
import { ApiError } from '../utils/errors.ts';
import type { AppConfig } from '../utils/config.ts';

export interface DeepSeekUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

interface DeepSeekResponse {
  choices?: Array<{ message?: { content?: string } }>;
  usage?: DeepSeekUsage;
  error?: { message?: string; type?: string };
}

export interface CallResult {
  content: string;
  usage: DeepSeekUsage | null;
  requestCount: number;
}

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface CallOptions {
  temperature?: number;
  maxTokens?: number;
  /** 默认 true；对话场景应显式传 false，否则会强制 JSON 输出 */
  jsonMode?: boolean;
}

export async function callDeepSeek(config: AppConfig, messages: ChatMessage[], options: CallOptions): Promise<CallResult> {
  if (!config.deepseekApiKey) {
    throw ApiError.serviceUnavailable('未配置 DeepSeek API Key，请在 Cloudflare Worker 中设置 DEEPSEEK_API_KEY');
  }
  const body: Record<string, unknown> = {
    model: config.deepseekModel,
    messages,
    temperature: options.temperature ?? 0.4,
    max_tokens: options.maxTokens ?? config.aiMaxOutputTokens,
    stream: false,
  };
  if (options.jsonMode !== false) body.response_format = { type: 'json_object' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.aiTimeoutMs);
  try {
    const response = await fetch(`${config.deepseekBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.deepseekApiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      if (response.status === 401) throw ApiError.serviceUnavailable('DeepSeek API Key 无效，请检查 Secret 配置');
      if (response.status === 402) throw ApiError.serviceUnavailable('DeepSeek 账户余额不足，请充值后重试');
      if (response.status === 429) throw ApiError.tooManyRequests('DeepSeek 接口请求过于频繁，请稍后重试');
      throw ApiError.serviceUnavailable(`DeepSeek 接口返回 ${response.status}`, { body: text.slice(0, 300) });
    }
    let parsed: DeepSeekResponse;
    try {
      parsed = JSON.parse(text) as DeepSeekResponse;
    } catch {
      throw ApiError.serviceUnavailable('DeepSeek 返回内容不是合法 JSON');
    }
    const content = parsed.choices?.[0]?.message?.content;
    if (!content || typeof content !== 'string') {
      throw ApiError.serviceUnavailable('DeepSeek 返回内容为空');
    }
    return { content, usage: parsed.usage ?? null, requestCount: 1 };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw ApiError.serviceUnavailable('DeepSeek 调用超时，请减少生成数量或稍后重试');
    }
    throw ApiError.serviceUnavailable('无法连接 DeepSeek 接口，请检查网络或 BASE_URL 配置');
  } finally {
    clearTimeout(timer);
  }
}
