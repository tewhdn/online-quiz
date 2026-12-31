<script setup lang="ts">
import { CircleHelp } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { practiceApi, questionApi } from '../../api';
import { ApiClientError } from '../../api/client';
import type { AnswerResult, PracticeAnswerKey, PracticeSessionView, QuestionType } from '../../types';
import { takeCachedPracticeSession } from '../../utils/practiceSessionCache';
import { answerText, difficultyLabel, modeLabel, typeLabel } from '../../utils/format';
import { useToast } from '../../composables/useToast';
import QuestionOptions from '../../components/QuestionOptions.vue';
import RichContent from '../../components/RichContent.vue';
import ProgressBar from '../../components/ProgressBar.vue';
import ConfirmDialog from '../../components/ConfirmDialog.vue';
import LoadingBlock from '../../components/LoadingBlock.vue';
import EmptyState from '../../components/EmptyState.vue';
import { CircleCheck, CircleX, Star } from '@lucide/vue';
import { useCompanionStore } from '../../stores/companion';

interface AnswerInfo {
  questionId: string;
  isCorrect: boolean;
  userAnswer: string[];
  correctAnswer: string[];
  explanation: string;
}

const route = useRoute();
const router = useRouter();
const toast = useToast();
const companion = useCompanionStore();

const view = ref<PracticeSessionView | null>(null);
const loading = ref(true);
const error = ref('');
const index = ref(0);
const selected = ref<string[]>([]);
const submitting = ref(false);
const answers = ref<Record<string, AnswerInfo>>({});
const favorites = ref<Record<string, boolean>>({});
const questionStartedAt = ref(Date.now());
const finishOpen = ref(false);
const finishing = ref(false);
const summary = ref<{ answeredCount: number; correctCount: number; totalQuestions: number; accuracy: number } | null>(null);
const syncPending = ref(0);
const syncFailed = ref(0);
/** 后台同步中/失败的答案，key 为题号；失败项保留以便重试，结束练习前必须清空。 */
const pendingAnswers = new Map<string, Promise<void>>();
const failedAnswers = new Map<string, { answer: string[]; sessionId: string; timeSpentMs: number }>();

const sessionId = computed(() => String(route.params.id ?? ''));
const answerKeyById = computed(() => new Map((view.value?.keys ?? []).map((item) => [item.questionId, item])));
const questions = computed(() => view.value?.questions ?? []);
const current = computed(() => questions.value[index.value] ?? null);
const currentAnswer = computed(() => (current.value ? answers.value[current.value.id] : undefined));
const answeredCount = computed(() => Object.keys(answers.value).length);
const totalCount = computed(() => questions.value.length || view.value?.session.totalQuestions || 0);
const isMultiple = computed(() => current.value?.type === 'multiple');
const isFavorite = computed(() => (current.value ? favorites.value[current.value.id] ?? current.value.isFavorite ?? false : false));
const canSubmit = computed(() => Boolean(current.value) && !currentAnswer.value && selected.value.length > 0 && !submitting.value);

function normalizeLocalChoice(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim().toUpperCase()).filter(Boolean);
  }
  return String(value ?? '')
    .split(/[,，;；|、\s]+/)
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
}

function normalizeLocalBoolean(value: unknown): string[] | null {
  if (Array.isArray(value)) {
    if (value.length !== 1) return null;
    return normalizeLocalBoolean(value[0]);
  }
  if (typeof value === 'boolean') return [String(value)];
  if (typeof value === 'number') {
    if (value === 1) return ['true'];
    if (value === 0) return ['false'];
    return null;
  }
  const raw = String(value ?? '').trim().toLowerCase();
  if (['true', 't', 'yes', 'y', '1', '正确', '对', '是'].includes(raw)) return ['true'];
  if (['false', 'f', 'no', 'n', '0', '错误', '错', '否'].includes(raw)) return ['false'];
  return null;
}

/** 与后端 gradeAnswer 完全一致：选择题集合相等，判断题归一化后相等。 */
function gradeLocally(type: QuestionType, correctAnswer: string[], userAnswer: unknown): boolean {
  let submitted: string[];
  if (type === 'boolean') {
    const normalized = normalizeLocalBoolean(userAnswer);
    if (!normalized) return false;
    submitted = normalized;
  } else {
    submitted = Array.from(new Set(normalizeLocalChoice(userAnswer))).sort();
  }
  const expected = Array.from(new Set(correctAnswer.map((item) => String(item).toLowerCase()))).sort();
  const actual = Array.from(new Set(submitted.map((item) => String(item).toLowerCase()))).sort();
  return expected.length === actual.length && expected.every((value, index) => value === actual[index]);
}

function reconcileAnswer(questionId: string, server: AnswerResult): void {
  const info = answers.value[questionId];
  if (!info || info.isCorrect === server.isCorrect) return;
  // 正常情况下本地与服务端判分一致；若服务端校正了结果，同步统计与界面。
  answers.value = { ...answers.value, [questionId]: { ...info, isCorrect: server.isCorrect } };
  if (view.value) {
    const previous = info.isCorrect ? 1 : 0;
    view.value.session.correctCount = Math.max(0, view.value.session.correctCount - previous + (server.isCorrect ? 1 : 0));
  }
}

/**
 * 本地立刻判分展示，网络提交在后台完成。
 * 使用 keepalive，用户快速翻题/离开页面时请求仍有机会送达；失败项留待重试或结束前补交。
 */
function enqueueSync(
  questionId: string,
  payload: { answer: string[]; sessionId: string; timeSpentMs: number },
): void {
  if (pendingAnswers.has(questionId)) return;
  syncPending.value += 1;
  const task = questionApi
    .answer(questionId, payload, { keepalive: true })
    .then((result) => {
      failedAnswers.delete(questionId);
      syncFailed.value = failedAnswers.size;
      reconcileAnswer(questionId, result.data);
    })
    .catch((err) => {
      failedAnswers.set(questionId, payload);
      syncFailed.value = failedAnswers.size;
      console.warn('答案后台同步失败，将在结束练习前重试', err);
    })
    .finally(() => {
      pendingAnswers.delete(questionId);
      syncPending.value = Math.max(0, syncPending.value - 1);
    });
  pendingAnswers.set(questionId, task);
}

function retryFailed(): void {
  for (const [questionId, payload] of Array.from(failedAnswers)) {
    failedAnswers.delete(questionId);
    syncFailed.value = failedAnswers.size;
    enqueueSync(questionId, payload);
  }
}

async function ensureSynced(): Promise<boolean> {
  if (pendingAnswers.size > 0) await Promise.all(Array.from(pendingAnswers.values()));
  if (failedAnswers.size > 0) {
    retryFailed();
    if (pendingAnswers.size > 0) await Promise.all(Array.from(pendingAnswers.values()));
  }
  return pendingAnswers.size === 0 && failedAnswers.size === 0;
}

function applyAnswers(list: AnswerInfo[]): void {
  const map: Record<string, AnswerInfo> = {};
  for (const item of list) map[item.questionId] = item;
  answers.value = map;
}

function syncSelected(): void {
  const question = current.value;
  selected.value = question ? answers.value[question.id]?.userAnswer ?? [] : [];
  questionStartedAt.value = Date.now();
}

function hydrateView(data: PracticeSessionView): void {
  view.value = data;
  applyAnswers(data.answers);
  favorites.value = Object.fromEntries(data.questions.map((item) => [item.id, item.isFavorite ?? false]));
  const firstUnanswered = data.questions.findIndex((item) => !answers.value[item.id]);
  index.value = firstUnanswered === -1 ? Math.max(0, data.questions.length - 1) : firstUnanswered;
  if (data.session.status === 'finished' && !summary.value) {
    summary.value = {
      answeredCount: data.session.answeredCount,
      correctCount: data.session.correctCount,
      totalQuestions: data.session.totalQuestions,
      accuracy:
        data.session.answeredCount > 0
          ? Math.round((data.session.correctCount / data.session.answeredCount) * 10000) / 100
          : 0,
    };
  }
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const result = await practiceApi.get(sessionId.value);
    hydrateView(result.data);
    syncSelected();
  } catch (err) {
    error.value = err instanceof Error ? err.message : '练习加载失败';
  } finally {
    loading.value = false;
  }
}

/** 兼容没有下发 keys 的旧会话（正常路径不会走到这里）。 */
async function submitToServer(questionId: string, userAnswer: string[], startedAt: number): Promise<void> {
  submitting.value = true;
  error.value = '';
  try {
    const result = await questionApi.answer(questionId, {
      answer: userAnswer,
      sessionId: sessionId.value,
      timeSpentMs: Date.now() - startedAt,
    });
    const info: AnswerInfo = {
      questionId,
      isCorrect: result.data.isCorrect,
      userAnswer,
      correctAnswer: result.data.correctAnswer,
      explanation: result.data.explanation,
    };
    answers.value = { ...answers.value, [questionId]: info };
    if (view.value && !result.data.duplicate) {
      view.value.session.answeredCount += 1;
      if (result.data.isCorrect) view.value.session.correctCount += 1;
    }
    companion.reactToAnswer(result.data.isCorrect);
  } catch (err) {
    if (err instanceof ApiClientError && err.code === 'CONFLICT') {
      toast.info('该题已提交，正在同步最新状态');
      await load();
    } else {
      error.value = err instanceof Error ? err.message : '提交失败，请重试';
    }
  } finally {
    submitting.value = false;
  }
}

/** 练习模式本地即时判分：交互零等待，服务端提交在后台幂等完成。 */
function submit(): void {
  const question = current.value;
  if (!question || submitting.value) return;
  if (currentAnswer.value) {
    next();
    return;
  }
  if (selected.value.length === 0) {
    error.value = '请先选择答案';
    return;
  }
  const key: PracticeAnswerKey | undefined = answerKeyById.value.get(question.id);
  if (!key) {
    void submitToServer(question.id, [...selected.value], questionStartedAt.value);
    return;
  }
  error.value = '';
  const userAnswer = [...selected.value];
  const isCorrect = gradeLocally(question.type, key.correctAnswer, userAnswer);
  const info: AnswerInfo = {
    questionId: question.id,
    isCorrect,
    userAnswer,
    correctAnswer: key.correctAnswer,
    explanation: key.explanation,
  };
  answers.value = { ...answers.value, [question.id]: info };
  if (view.value) {
    view.value.session.answeredCount += 1;
    if (isCorrect) view.value.session.correctCount += 1;
  }
  // 桌宠立即跟着情绪反馈，不等网络。
  companion.reactToAnswer(isCorrect);
  enqueueSync(question.id, {
    answer: userAnswer,
    sessionId: sessionId.value,
    timeSpentMs: Date.now() - questionStartedAt.value,
  });
}

function next(): void {
  if (index.value < questions.value.length - 1) {
    index.value += 1;
    syncSelected();
  }
}

function prev(): void {
  if (index.value > 0) {
    index.value -= 1;
    syncSelected();
  }
}

async function toggleFavorite(): Promise<void> {
  if (!current.value) return;
  const nextValue = !isFavorite.value;
  try {
    await questionApi.toggleFavorite(current.value.id, nextValue);
    favorites.value = { ...favorites.value, [current.value.id]: nextValue };
    toast.success(nextValue ? '已加入收藏' : '已取消收藏');
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '收藏操作失败');
  }
}

async function finish(): Promise<void> {
  finishing.value = true;
  if (!(await ensureSynced())) {
    toast.error('还有答案未同步成功，请检查网络后重试');
    finishing.value = false;
    return;
  }
  try {
    const result = await practiceApi.finish(sessionId.value);
    summary.value = result.data;
    finishOpen.value = false;
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '结束练习失败');
  } finally {
    finishing.value = false;
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (summary.value || finishOpen.value) return;
  const target = event.target as HTMLElement | null;
  if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
  const key = event.key.toUpperCase();
  const options = current.value?.type === 'boolean' ? [{ key: 'true' }, { key: 'false' }] : current.value?.options ?? [];
  const indexByKey = options.findIndex((option) => option.key.toUpperCase() === key);
  const indexByNumber = Number(event.key) - 1;
  const targetIndex = indexByKey >= 0 ? indexByKey : indexByNumber;
  if (targetIndex >= 0 && targetIndex < options.length && !currentAnswer.value) {
    const optionKey = options[targetIndex].key;
    if (isMultiple.value) {
      selected.value = selected.value.includes(optionKey)
        ? selected.value.filter((item) => item !== optionKey)
        : [...selected.value, optionKey];
    } else {
      selected.value = [optionKey];
    }
    event.preventDefault();
    return;
  }
  if (event.key === 'Enter') {
    submit();
  } else if (event.key === 'ArrowRight') {
    next();
  } else if (event.key === 'ArrowLeft') {
    prev();
  }
}

watch(index, syncSelected);

/**
 * 把当前题目同步给「大肥鱼」AI 助手。
 * 答完之前不传正确答案与解析；答完后才带上，便于它讲「为什么错」。
 */
watch(
  [current, currentAnswer],
  () => {
    const question = current.value;
    if (!question) {
      companion.clearQuestion();
      return;
    }
    const info = currentAnswer.value;
    companion.setQuestion(
      {
        stem: question.stem,
        type: question.type,
        subject: question.subject,
        category: question.category,
        knowledgePoints: question.knowledgePoints,
        options: question.options,
        userAnswer: info?.userAnswer ?? [],
        answered: Boolean(info),
        isCorrect: info ? info.isCorrect : null,
        correctAnswer: info?.correctAnswer ?? [],
        explanation: info?.explanation ?? '',
      },
      'practice',
    );
  },
  { immediate: true },
);

onMounted(() => {
  // start 的结果通常已缓存：首屏直接用，不再往返一次 GET。
  // 刷新/直链/旧会话才需要回源。
  const cached = takeCachedPracticeSession(sessionId.value);
  if (cached) {
    hydrateView(cached);
    syncSelected();
  } else {
    void load();
  }
  window.addEventListener('keydown', onKeydown);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  companion.clearQuestion();
});
</script>

<template>
  <div class="stack">
    <div class="row-between">
      <RouterLink class="btn btn-ghost btn-sm" to="/practice">← 退出练习</RouterLink>
      <div class="row" style="gap: 8px">
        <button
          v-if="syncFailed > 0"
          class="badge badge-danger"
          type="button"
          title="点击重试上传"
          @click="retryFailed"
        >
          答案同步失败 {{ syncFailed }} · 重试
        </button>
        <span v-if="syncPending > 0" class="badge badge-warning">答案同步中 {{ syncPending }}</span>
        <span class="badge">{{ modeLabel(view?.session.mode ?? '') }}</span>
        <span class="badge badge-primary">已答 {{ answeredCount }} / {{ totalCount }}</span>
      </div>
    </div>

    <LoadingBlock v-if="loading" text="正在加载练习…" />

    <div v-else-if="error && !view" class="card">
      <div class="error-box">{{ error }}</div>
      <div class="row" style="margin-top: 14px">
        <button class="btn btn-primary" @click="load">重试</button>
        <RouterLink class="btn btn-ghost" to="/practice">返回刷题</RouterLink>
      </div>
    </div>

    <EmptyState v-else-if="!current" title="练习中没有题目" description="该练习可能已结束或题目已下架" :icon="CircleHelp">
      <RouterLink class="btn btn-primary btn-sm" to="/practice">重新选择</RouterLink>
    </EmptyState>

    <template v-else>
      <section class="card">
        <ProgressBar :value="answeredCount" :max="totalCount" :label="`进度 ${answeredCount} / ${totalCount}`" />
        <div class="divider" />
        <div class="question-meta">
          <span class="badge badge-primary">{{ typeLabel(current.type) }}</span>
          <span class="badge">难度 {{ current.difficulty }} · {{ difficultyLabel(current.difficulty) }}</span>
          <span class="badge">{{ current.subject }}</span>
          <span v-if="current.category" class="badge">{{ current.category }}</span>
          <span class="spacer" style="flex: 1" />
          <button class="btn btn-sm btn-ghost" type="button" @click="toggleFavorite">
            <Star :size="15" :fill="isFavorite ? 'currentColor' : 'none'" /> {{ isFavorite ? '已收藏' : '收藏' }}
          </button>
        </div>

        <div class="row-between" style="margin-bottom: 8px">
          <span class="small muted">第 {{ index + 1 }} 题 / 共 {{ totalCount }} 题</span>
          <span v-if="isMultiple" class="badge badge-warning">多选题：需全部选对才得分</span>
        </div>

        <div class="question-stem"><RichContent :text="current.stem" /></div>

        <QuestionOptions
          v-model="selected"
          :options="current.options"
          :type="current.type"
          :multiple="isMultiple"
          :disabled="Boolean(currentAnswer) || submitting"
          :result="currentAnswer ? { correctAnswer: currentAnswer.correctAnswer, userAnswer: currentAnswer.userAnswer, isCorrect: currentAnswer.isCorrect } : null"
        />

        <div v-if="current.knowledgePoints.length > 0" class="row" style="margin-top: 14px; gap: 6px">
          <span class="tiny muted">知识点：</span>
          <span v-for="point in current.knowledgePoints" :key="point" class="badge">{{ point }}</span>
        </div>

        <div v-if="currentAnswer" class="answer-feedback" :class="currentAnswer.isCorrect ? 'correct' : 'wrong'">
          <div class="feedback-title" :class="currentAnswer.isCorrect ? 'correct' : 'wrong'">
            <CircleCheck v-if="currentAnswer.isCorrect" :size="16" /> <CircleX v-else :size="16" /> {{ currentAnswer.isCorrect ? '回答正确' : '回答错误' }}
          </div>
          <div class="small">
            你的答案：<strong>{{ answerText(currentAnswer.userAnswer, current.type) }}</strong> ·
            正确答案：<strong>{{ answerText(currentAnswer.correctAnswer, current.type) }}</strong>
          </div>
          <div v-if="currentAnswer.explanation" class="small" style="margin-top: 8px">
            <RichContent :text="currentAnswer.explanation" />
          </div>
        </div>

        <div v-if="error" class="error-box" style="margin-top: 14px">{{ error }}</div>
      </section>

      <div class="row-between">
        <button class="btn btn-ghost" type="button" :disabled="index === 0" @click="prev">← 上一题</button>
        <div class="row" style="gap: 8px">
          <button class="btn btn-ghost" type="button" @click="finishOpen = true">结束练习</button>
          <button
            v-if="!currentAnswer"
            class="btn btn-primary"
            type="button"
            :disabled="!canSubmit"
            @click="submit"
          >
            <span v-if="submitting" class="spinner" />
            {{ submitting ? '判分中…' : '提交答案' }}
          </button>
          <button v-else class="btn btn-primary" type="button" :disabled="index >= totalCount - 1" @click="next">
            下一题 →
          </button>
        </div>
      </div>
    </template>

    <ConfirmDialog
      :open="finishOpen"
      title="结束本次练习？"
      :message="`已完成 ${answeredCount} / ${totalCount} 题，未作答的题目不会计入正确率。`"
      confirm-text="结束练习"
      :loading="finishing"
      @cancel="finishOpen = false"
      @confirm="finish"
    />

    <Teleport to="body">
      <div v-if="summary" class="modal-backdrop" @click.self="summary = null">
        <div class="modal">
          <div class="modal-header"><h2>练习完成</h2></div>
          <div class="stat-strip summary-stats" style="margin-bottom: 16px">
            <div class="stat-card">
              <div class="stat-label">已作答</div>
              <div class="stat-value">{{ summary.answeredCount }}</div>
            </div>
            <div class="stat-card success">
              <div class="stat-label">答对</div>
              <div class="stat-value">{{ summary.correctCount }}</div>
            </div>
            <div class="stat-card">
              <div class="stat-label">正确率</div>
              <div class="stat-value">{{ summary.accuracy }}%</div>
            </div>
          </div>
          <p class="muted small">本次共 {{ summary.totalQuestions }} 道题，答错的题目已自动加入错题本。</p>
          <div class="modal-footer">
            <button class="btn btn-ghost" @click="summary = null">留在本页</button>
            <button class="btn btn-ghost" @click="router.push('/practice')">再练一组</button>
            <button class="btn btn-primary" @click="router.push('/')">返回首页</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
