<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { NIcon } from 'naive-ui';
import { ArrowUp, BellOff, BellRing, Loader, X } from '@lucide/vue';
import { useAuthStore } from '../stores/auth';
import { MAX_PET_INPUT, useCompanionStore } from '../stores/companion';

/**
 * 大肥鱼桌宠。
 *
 * - 角色本人站在页面上（可拖拽），不弹聊天面板；
 * - 说话用头顶的气泡 + 一句话输入条；
 * - 会眨眼、会呼吸、答对答错会反应、隔一阵会主动搭话（可静音）。
 */

const auth = useAuthStore();
const route = useRoute();
const pet = useCompanionStore();

const vw = ref(typeof window === 'undefined' ? 1280 : window.innerWidth);
const vh = ref(typeof window === 'undefined' ? 800 : window.innerHeight);
const isNarrow = computed(() => vw.value < 760);
const petHeight = ref(vw.value < 560 ? 132 : 200);
const blinking = ref(false);
const inputRef = ref<HTMLInputElement | null>(null);
const bubbleEl = ref<HTMLElement | null>(null);
const bubbleShift = ref(0);
const dragging = ref(false);

let blinkTimer: number | undefined;
let chatterTimer: number | undefined;
let dragStart = { x: 0, y: 0, fx: 0, fy: 0, moved: false };
let suppressClick = false;

const visible = computed(() => auth.isAuthenticated && !route.meta.guest && pet.enabled);
const frame = computed(() => (blinking.value || pet.mood === 'happy' ? '/pet-blink.png' : '/pet-idle.png'));

/** 脚底锚点（视口坐标）；窄屏要额外让出底部导航的高度 */
const anchor = computed(() => {
  const bottomReserve = isNarrow.value ? 74 : 6;
  return {
    x: Math.min(vw.value - 92, Math.max(92, pet.fx * vw.value)),
    y: Math.min(vh.value - bottomReserve, Math.max(vh.value * 0.12, pet.fy * vh.value)),
  };
});

const wrapStyle = computed(() => ({
  left: `${anchor.value.x}px`,
  top: `${anchor.value.y}px`,
  '--pet-h': `${petHeight.value}px`,
}));

const bubbleStyle = computed(() => ({ '--bubble-shift': `${bubbleShift.value}px` }));

// ---------------------------------------------------------------------------
// 尺寸 / 眨眼 / 闲聊
// ---------------------------------------------------------------------------
function onResize(): void {
  vw.value = window.innerWidth;
  vh.value = window.innerHeight;
  petHeight.value = vw.value < 560 ? 132 : 200;
  void nextTick(updateBubbleShift);
}

function scheduleBlink(): void {
  const delay = 2600 + Math.random() * 4200;
  blinkTimer = window.setTimeout(() => {
    blinking.value = true;
    window.setTimeout(() => {
      blinking.value = false;
    }, 150);
    scheduleBlink();
  }, delay);
}

function scheduleChatter(): void {
  const delay = 110_000 + Math.random() * 120_000;
  chatterTimer = window.setTimeout(() => {
    if (document.visibilityState === 'visible') pet.setIdleChatter();
    scheduleChatter();
  }, delay);
}

function stopTimers(): void {
  if (blinkTimer) window.clearTimeout(blinkTimer);
  if (chatterTimer) window.clearTimeout(chatterTimer);
  blinkTimer = undefined;
  chatterTimer = undefined;
}

function onVisibility(): void {
  if (document.visibilityState === 'visible') {
    stopTimers();
    scheduleBlink();
    scheduleChatter();
  } else {
    stopTimers();
  }
}

// ---------------------------------------------------------------------------
// 气泡位置（贴边时自动左右挪，避免被切掉）
// ---------------------------------------------------------------------------
function updateBubbleShift(): void {
  const el = bubbleEl.value;
  if (!el) {
    bubbleShift.value = 0;
    return;
  }
  const half = el.offsetWidth / 2;
  const center = anchor.value.x;
  const left = center - half;
  const right = center + half;
  if (left < 10) bubbleShift.value = 10 - left;
  else if (right > vw.value - 10) bubbleShift.value = vw.value - 10 - right;
  else bubbleShift.value = 0;
}

watch([() => pet.bubble, () => pet.displayText, () => pet.askOpen, anchor], () => {
  void nextTick(updateBubbleShift);
});

// ---------------------------------------------------------------------------
// 拖拽
// ---------------------------------------------------------------------------
function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0 && event.pointerType === 'mouse') return;
  dragging.value = true;
  dragStart = {
    x: event.clientX,
    y: event.clientY,
    fx: pet.fx,
    fy: pet.fy,
    moved: false,
  };
  (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
}

function onPointerMove(event: PointerEvent): void {
  if (!dragging.value) return;
  const dx = event.clientX - dragStart.x;
  const dy = event.clientY - dragStart.y;
  if (!dragStart.moved && Math.hypot(dx, dy) > 5) dragStart.moved = true;
  if (!dragStart.moved) return;
  pet.moveTo((dragStart.x + dx) / vw.value, (dragStart.y + dy) / vh.value);
  void nextTick(updateBubbleShift);
}

function onPointerUp(event: PointerEvent): void {
  if (!dragging.value) return;
  dragging.value = false;
  (event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId);
  if (dragStart.moved) {
    pet.commitPosition();
    // 拖动结束后浏览器仍会补一个 click，这里标记为忽略，避免误开输入条
    suppressClick = true;
  }
}

/**
 * 点击统一走 click 事件：
 * 真实指针交互的 click 在 pointerup 之后触发；键盘回车/读屏激活只发 click，
 * 两种情况都能命中。
 */
function onBodyClick(): void {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  if (pet.askOpen) pet.closeAsk();
  else pet.openAsk();
}

// ---------------------------------------------------------------------------
// 输入
// ---------------------------------------------------------------------------
async function submit(): Promise<void> {
  const text = pet.draft.trim();
  if (!text || !pet.canSend) return;
  await pet.send(text);
}

function onInputKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.stopPropagation();
    pet.closeAsk();
  }
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && pet.askOpen) pet.closeAsk();
}

function clearConversation(): void {
  pet.closeAsk();
  pet.setQuestion(null, 'none');
  pet.greet();
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------
watch(
  () => auth.isAuthenticated,
  (authed) => {
    if (authed) void pet.loadStatus();
    else pet.clearAll();
  },
  { immediate: true },
);

watch(
  () => pet.askOpen,
  async (open) => {
    if (!open) return;
    await nextTick();
    inputRef.value?.focus();
    updateBubbleShift();
  },
);

onMounted(() => {
  pet.bootstrap();
  pet.initPosition(vw.value, vh.value);
  window.addEventListener('resize', onResize);
  window.addEventListener('keydown', onWindowKeydown);
  document.addEventListener('visibilitychange', onVisibility);
  scheduleBlink();
  scheduleChatter();
});

onBeforeUnmount(() => {
  stopTimers();
  window.removeEventListener('resize', onResize);
  window.removeEventListener('keydown', onWindowKeydown);
  document.removeEventListener('visibilitychange', onVisibility);
});
</script>

<template>
  <div v-if="visible" class="pet-root">
    <div class="pet-wrap" :style="wrapStyle" :class="[`mood-${pet.mood}`, { 'is-dragging': dragging, 'is-talking': Boolean(pet.bubble) }]">
      <!-- 宠物说的话 -->
      <transition name="pet-bubble">
        <div
          v-if="pet.bubble"
          ref="bubbleEl"
          class="pet-bubble"
          :class="[`tone-${pet.bubble.tone}`, { 'no-tail': pet.askOpen }]"
          :style="bubbleStyle"
          role="status"
          aria-live="polite"
        >
          <!-- 用户刚问的那句，用一条小尾巴标出来 -->
          <p v-if="pet.lastUserLine && pet.askOpen" class="pet-said">{{ pet.lastUserLine }}</p>
          <p class="pet-line">
            <span v-if="pet.sending && !pet.displayText" class="pet-dots" aria-label="正在思考"><i /><i /><i /></span>
            <template v-else>{{ pet.displayText }}</template>
          </p>
          <div v-if="pet.bubble.actions.length" class="pet-bubble-actions">
            <button
              v-for="action in pet.bubble.actions"
              :key="action.id"
              type="button"
              class="pet-mini-btn"
              @click.stop="pet.runAction(action.id)"
            >
              {{ action.label }}
            </button>
          </div>
        </div>
      </transition>

      <!-- 一句话输入条 -->
      <transition name="pet-ask">
        <form v-if="pet.askOpen" class="pet-ask" :style="bubbleStyle" @submit.prevent="submit">
          <input
            ref="inputRef"
            v-model="pet.draft"
            class="pet-input"
            type="text"
            :maxlength="MAX_PET_INPUT"
            :disabled="!pet.canSend"
            :placeholder="pet.exhausted ? '今天聊够啦，明天见' : pet.isExam ? '问思路，不给答案哦' : '想问我点什么？'"
            @keydown="onInputKeydown"
          />
          <button type="submit" class="pet-send" :disabled="!pet.canSend || !pet.draft.trim()" aria-label="发送">
            <NIcon :size="15"><ArrowUp /></NIcon>
          </button>
          <button
            type="button"
            class="pet-quiet"
            :title="pet.quiet ? '恢复闲聊' : '暂时安静'"
            :aria-label="pet.quiet ? '恢复闲聊' : '暂时安静'"
            @click="pet.toggleQuiet()"
          >
            <NIcon :size="14"><BellOff v-if="!pet.quiet" /><BellRing v-else /></NIcon>
          </button>
          <button type="button" class="pet-close" title="收起" aria-label="收起输入框" @click="pet.closeAsk()">
            <NIcon :size="14"><X /></NIcon>
          </button>
        </form>
      </transition>

      <!-- 角色本体（拖拽 / 点击） -->
      <div
        class="pet-body"
        role="button"
        tabindex="0"
        :aria-label="`${pet.assistantName} AI 桌宠：点击对话，可拖动`"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @click="onBodyClick"
        @keydown.enter.prevent="pet.openAsk()"
        @keydown.space.prevent="pet.openAsk()"
      >
        <img class="pet-sprite" :src="frame" :alt="pet.assistantName" draggable="false" decoding="async" />
        <span v-if="!pet.interacted" class="pet-tip">戳我</span>
        <span v-if="pet.sending" class="pet-thinking" aria-hidden="true"><NIcon :size="12"><Loader /></NIcon></span>
      </div>
    </div>
  </div>
</template>
