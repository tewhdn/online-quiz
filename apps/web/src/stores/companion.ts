import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { ApiClientError, companionApi } from '../api';
import type { CompanionChatTurn, CompanionMode, CompanionQuestionContext } from '../types';

/**
 * 大肥鱼桌宠的状态。
 *
 * 设计取舍：
 * - 桌宠站在页面上，对话用「气泡 + 一句话输入条」表达，不做聊天面板；
 * - 角色位置按视口比例存 localStorage，换分辨率不会跑到屏幕外；
 * - 聊天记录只存在内存里（不落盘、不上服务端），刷新即清空；
 * - 闲聊、主动搭话都做节流，避免桌宠变成骚扰源。
 */

export type PetMood = 'idle' | 'happy' | 'sad' | 'think';
export type PetTone = 'info' | 'ok' | 'warn';
export type PetActionId = 'explain' | 'later';

export interface PetBubble {
  text: string;
  tone: PetTone;
  actions: Array<{ id: PetActionId; label: string }>;
}

export const MAX_PET_INPUT = 800;

const HISTORY_LIMIT = 10;
const STORAGE_KEY = 'oq-pet-state';
/** 桌宠离视口左右边缘的最小距离，保证气泡不会被切掉 */
const EDGE_MARGIN = 148;
/** 主动搭话的最小间隔 */
const HINT_COOLDOWN = 120_000;

const IDLE_LINES = [
  '这题不会的话，戳我一下就行～',
  '记得错题要回头看哦。',
  '唔…我在旁边看着你写。',
  '要不要先做两道简单的热热身？',
  '做累了就休息五分钟，效率反而更高。',
  '有不懂的知识点，随时喊我。',
];

const CORRECT_LINES = ['答对了！就是这个感觉～', '对的！这题你稳了。', '诶，不错嘛。'];
const WRONG_LINES = ['唔…这题先记下来，等下我陪你复盘。', '没关系，错一次比背十次记得牢。'];

let seq = 0;
const nextId = () => `m_${Date.now().toString(36)}_${(seq += 1).toString(36)}`;
const pick = <T,>(list: T[]): T => list[Math.floor(Math.random() * list.length)];

/** 把后端错误码翻译成桌宠能说出口的话 */
function friendlyMessage(error: ApiClientError): string {
  switch (error.code) {
    case 'CHAT_QUOTA_EXCEEDED':
      return '今天聊够啦，明天再来找我吧。';
    case 'SERVICE_UNAVAILABLE':
      return '唔…我这边连不上脑子了，过会儿再试试？';
    case 'RATE_LIMITED':
      return '你问得有点快，让我喘口气…';
    case 'NETWORK_ERROR':
      return '网络好像断了，检查一下？';
    case 'PASSWORD_CHANGE_REQUIRED':
      return '先把初始密码改掉，我才敢跟你聊天。';
    default:
      return error.message || '这一问没成功，再试一次？';
  }
}

interface PersistedState {
  fx?: number;
  fy?: number;
  quiet?: boolean;
  interacted?: boolean;
}

function readPersisted(): PersistedState {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as PersistedState;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export const useCompanionStore = defineStore('companion', () => {
  const enabled = ref(false);
  const statusLoaded = ref(false);
  const statusLoading = ref(false);
  const assistantName = ref('大肥鱼');
  const dailyLimit = ref(0);
  const remaining = ref<number | null>(null);
  const sending = ref(false);

  /** 角色位置：视口比例，避免换屏幕后跑到看不见的地方 */
  const fx = ref(0.88);
  const fy = ref(0.9);
  const quiet = ref(false);
  const interacted = ref(false);

  const mood = ref<PetMood>('idle');
  const bubble = ref<PetBubble | null>(null);
  const displayText = ref('');
  const askOpen = ref(false);
  const draft = ref('');
  const lastUserLine = ref('');

  const context = ref<CompanionQuestionContext | null>(null);
  const mode = ref<CompanionMode>('none');
  const history = ref<CompanionChatTurn[]>([]);

  let typeTimer: number | undefined;
  let bubbleTimer: number | undefined;
  let moodTimer: number | undefined;
  let lastHintAt = 0;
  let lastStem = '';
  let hasSavedPosition = false;

  const exhausted = computed(() => remaining.value !== null && remaining.value <= 0);
  const canSend = computed(() => enabled.value && !sending.value && !exhausted.value);
  const isExam = computed(() => mode.value === 'exam');

  // -------------------------------------------------------------------------
  // 持久化
  // -------------------------------------------------------------------------
  function persist(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ fx: fx.value, fy: fy.value, quiet: quiet.value, interacted: interacted.value }),
      );
    } catch {
      // 隐私模式下 localStorage 可能不可写，忽略
    }
  }

  function loadPersisted(): void {
    const saved = readPersisted();
    if (typeof saved.fx === 'number') {
      fx.value = saved.fx;
      hasSavedPosition = true;
    }
    if (typeof saved.fy === 'number') fy.value = saved.fy;
    if (typeof saved.quiet === 'boolean') quiet.value = saved.quiet;
    if (typeof saved.interacted === 'boolean') interacted.value = saved.interacted;
  }

  /**
   * 首次出现的默认站位：右下角、脚贴页面底边。
   * 这样不会压住练习页右上角的「提交答案」等操作按钮。
   */
  function initPosition(viewWidth: number, viewHeight: number): void {
    if (hasSavedPosition) return;
    if (viewWidth < 560) {
      // 移动端要避开底部导航
      fx.value = 0.82;
      fy.value = (viewHeight - 78) / viewHeight;
    } else {
      fx.value = (viewWidth - 92) / viewWidth;
      fy.value = 0.99;
    }
  }

  // -------------------------------------------------------------------------
  // 说话（气泡 + 打字机）
  // -------------------------------------------------------------------------
  function clearTimers(): void {
    if (typeTimer) window.clearInterval(typeTimer);
    if (bubbleTimer) window.clearTimeout(bubbleTimer);
    if (moodTimer) window.clearTimeout(moodTimer);
    typeTimer = undefined;
    bubbleTimer = undefined;
    moodTimer = undefined;
  }

  interface SayOptions {
    tone?: PetTone;
    actions?: Array<{ id: PetActionId; label: string }>;
    /** 自动收起时间（毫秒）；0 表示不自动收起 */
    hold?: number;
    /** 是否使用打字机效果 */
    type?: boolean;
  }

  function say(text: string, options: SayOptions = {}): void {
    if (!text) return;
    if (typeTimer) window.clearInterval(typeTimer);
    if (bubbleTimer) window.clearTimeout(bubbleTimer);
    bubble.value = { text, tone: options.tone ?? 'info', actions: options.actions ?? [] };
    // 长回复按比例加速，整体控制在 1.2-2 秒
    const step = options.type === false ? text.length : Math.max(1, Math.ceil(text.length / 90));
    if (step >= text.length) {
      displayText.value = text;
    } else {
      displayText.value = '';
      let cursor = 0;
      typeTimer = window.setInterval(() => {
        cursor = Math.min(text.length, cursor + step);
        displayText.value = text.slice(0, cursor);
        if (cursor >= text.length && typeTimer) {
          window.clearInterval(typeTimer);
          typeTimer = undefined;
        }
      }, 18);
    }
    const hold = options.hold ?? 0;
    if (hold > 0) {
      bubbleTimer = window.setTimeout(() => {
        // 正在被追问时不要收
        if (!askOpen.value && !sending.value) bubble.value = null;
      }, hold);
    }
  }

  function sayEphemeral(text: string, options: SayOptions = {}): void {
    say(text, { hold: 8000, ...options });
  }

  function setMood(next: PetMood, revertIn = 0): void {
    mood.value = next;
    if (moodTimer) window.clearTimeout(moodTimer);
    if (revertIn > 0) {
      moodTimer = window.setTimeout(() => {
        mood.value = 'idle';
      }, revertIn);
    }
  }

  // -------------------------------------------------------------------------
  // 服务端状态
  // -------------------------------------------------------------------------
  async function loadStatus(force = false): Promise<void> {
    if (statusLoading.value) return;
    if (statusLoaded.value && !force) return;
    statusLoading.value = true;
    try {
      const result = await companionApi.status();
      enabled.value = result.data.enabled;
      assistantName.value = result.data.name || '大肥鱼';
      dailyLimit.value = result.data.dailyLimit;
      remaining.value = result.data.remaining;
      statusLoaded.value = true;
    } catch {
      enabled.value = false;
    } finally {
      statusLoading.value = false;
    }
  }

  // -------------------------------------------------------------------------
  // 交互
  // -------------------------------------------------------------------------
  function moveTo(nextX: number, nextY: number): void {
    fx.value = Math.min(0.98, Math.max(0.02, nextX));
    fy.value = Math.min(0.99, Math.max(0.08, nextY));
  }

  function commitPosition(): void {
    persist();
  }

  function ensurePositionInView(vw: number, vh: number): { x: number; y: number } {
    const x = Math.min(vw - EDGE_MARGIN, Math.max(EDGE_MARGIN, fx.value * vw));
    const y = Math.min(vh - 6, Math.max(vh * 0.12, fy.value * vh));
    return { x, y };
  }

  function greet(): void {
    interacted.value = true;
    persist();
    if (isExam.value) {
      say('考试进行中，我不能给答案哦。不过思路和考点，我陪你过一遍。', { tone: 'warn' });
      return;
    }
    if (context.value?.stem) {
      say('这题想让我讲讲思路，还是先给个提示？', {
        actions: [
          { id: 'explain', label: '讲讲思路' },
          { id: 'later', label: '先不用' },
        ],
      });
      return;
    }
    say('我是大肥鱼～ 有不会的题或知识点，直接问我。', { hold: 9000 });
  }

  function openAsk(): void {
    askOpen.value = true;
    if (!bubble.value || bubble.value.tone === 'warn') greet();
    else interacted.value = true;
    void loadStatus();
  }

  function closeAsk(): void {
    askOpen.value = false;
    draft.value = '';
    if (bubble.value?.actions.length) bubble.value = null;
  }

  /** 主动搭话：只在用户搭理过桌宠、并且隔开一段时间之后 */
  function maybeOfferHelp(): void {
    if (!enabled.value || quiet.value || !interacted.value || askOpen.value || sending.value) return;
    if (!context.value?.stem || isExam.value) return;
    if (context.value.stem === lastStem) return;
    lastStem = context.value.stem;
    if (Date.now() - lastHintAt < HINT_COOLDOWN) return;
    lastHintAt = Date.now();
    setMood('idle');
    say('换新题了，要我一起看看吗？', {
      hold: 12_000,
      actions: [
        { id: 'explain', label: '看看' },
        { id: 'later', label: '不用' },
      ],
    });
  }

  function setIdleChatter(): void {
    if (!enabled.value || quiet.value || !interacted.value) return;
    if (askOpen.value || sending.value || bubble.value) return;
    sayEphemeral(pick(IDLE_LINES));
  }

  function reactToAnswer(isCorrect: boolean): void {
    if (!enabled.value) return;
    if (isCorrect) {
      setMood('happy', 1600);
      sayEphemeral(pick(CORRECT_LINES), { tone: 'ok' });
    } else {
      setMood('sad', 2000);
      sayEphemeral(pick(WRONG_LINES), { tone: 'warn' });
    }
  }

  // -------------------------------------------------------------------------
  // 对话
  // -------------------------------------------------------------------------
  async function send(raw: string): Promise<void> {
    const text = raw.trim().slice(0, MAX_PET_INPUT);
    if (!text) return;
    if (!enabled.value) {
      say('我现在还没被启用，去后台看看配置吧。', { tone: 'warn', hold: 6000 });
      return;
    }
    if (exhausted.value) {
      say('今天聊够啦，明天再来找我。', { tone: 'warn', hold: 6000 });
      return;
    }
    draft.value = '';
    lastUserLine.value = text;
    setMood('think');
    say('…', { type: false });
    sending.value = true;
    try {
      const result = await companionApi.chat({
        message: text,
        mode: mode.value,
        history: history.value.slice(-HISTORY_LIMIT),
        context: context.value,
      });
      remaining.value = result.data.quota.remaining;
      const turns: CompanionChatTurn[] = [
        ...history.value,
        { role: 'user', content: text },
        { role: 'assistant', content: result.data.reply },
      ];
      history.value = turns.filter((turn) => turn.content.trim()).slice(-HISTORY_LIMIT);
      setMood('idle');
      say(result.data.reply);
    } catch (err) {
      const clientError = err instanceof ApiClientError ? err : null;
      if (clientError?.code === 'CHAT_QUOTA_EXCEEDED') remaining.value = 0;
      setMood('sad', 1800);
      say(clientError ? friendlyMessage(clientError) : '网络好像断了，再试一次？', { tone: 'warn', hold: 9000 });
    } finally {
      sending.value = false;
    }
  }

  function runAction(id: PetActionId): void {
    if (id === 'explain') {
      askOpen.value = true;
      if (bubble.value) bubble.value = null;
      void send('这题该从哪下手？帮我理一下思路。');
      return;
    }
    bubble.value = null;
  }

  // -------------------------------------------------------------------------
  // 由页面驱动
  // -------------------------------------------------------------------------
  function setQuestion(next: CompanionQuestionContext | null, nextMode: CompanionMode = 'practice'): void {
    const changed = (context.value?.stem ?? '') !== (next?.stem ?? '');
    context.value = next;
    mode.value = next ? nextMode : 'none';
    // 换题后旧对话容易串台，直接清掉历史
    if (changed) history.value = [];
    if (changed && next?.stem) maybeOfferHelp();
  }

  function clearQuestion(): void {
    context.value = null;
    mode.value = 'none';
    lastStem = '';
  }

  function toggleQuiet(): void {
    quiet.value = !quiet.value;
    persist();
    if (quiet.value) sayEphemeral('好，我安静待着，需要我时就戳一下。');
  }

  /** 退出登录时清空，避免下个账号看到上一个人的对话 */
  function clearAll(): void {
    clearTimers();
    bubble.value = null;
    history.value = [];
    context.value = null;
    mode.value = 'none';
    lastUserLine.value = '';
    askOpen.value = false;
    draft.value = '';
    statusLoaded.value = false;
    enabled.value = false;
    remaining.value = null;
    interacted.value = false;
    mood.value = 'idle';
    lastStem = '';
  }

  function bootstrap(): void {
    loadPersisted();
  }

  return {
    // state
    enabled,
    statusLoaded,
    assistantName,
    dailyLimit,
    remaining,
    sending,
    fx,
    fy,
    quiet,
    interacted,
    mood,
    bubble,
    displayText,
    askOpen,
    draft,
    lastUserLine,
    context,
    mode,
    // getters
    exhausted,
    canSend,
    isExam,
    // actions
    bootstrap,
    initPosition,
    loadStatus,
    moveTo,
    commitPosition,
    ensurePositionInView,
    openAsk,
    closeAsk,
    greet,
    send,
    runAction,
    reactToAnswer,
    setIdleChatter,
    setQuestion,
    clearQuestion,
    toggleQuiet,
    clearAll,
  };
});
