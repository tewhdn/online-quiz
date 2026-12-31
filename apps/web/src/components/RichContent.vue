<script setup lang="ts">
import { computed, ref } from 'vue';

/**
 * 题面富文本：只识别本站图片 Markdown（![说明](/api/v1/media/<id>)），
 * 其余内容一律按纯文本渲染，不使用 v-html，避免题目/解析被注入任意 HTML。
 */
const props = withDefaults(defineProps<{ text: string; zoomable?: boolean }>(), { zoomable: true });

interface TextPart {
  kind: 'text';
  text: string;
}
interface ImagePart {
  kind: 'image';
  alt: string;
  src: string;
}
type Part = TextPart | ImagePart;

const IMAGE_PATTERN = /!\[([^\]]*)\]\((\/api\/v1\/media\/[A-Za-z0-9_-]+)\)/g;

const parts = computed<Part[]>(() => {
  const source = props.text ?? '';
  const result: Part[] = [];
  let cursor = 0;
  for (const match of source.matchAll(IMAGE_PATTERN)) {
    const start = match.index ?? 0;
    if (start > cursor) result.push({ kind: 'text', text: source.slice(cursor, start) });
    result.push({ kind: 'image', alt: match[1] || '题目图片', src: match[2] });
    cursor = start + match[0].length;
  }
  if (cursor < source.length) result.push({ kind: 'text', text: source.slice(cursor) });
  return result;
});

const zoomed = ref<{ src: string; alt: string } | null>(null);

function zoom(src: string, alt: string): void {
  if (!props.zoomable) return;
  zoomed.value = { src, alt };
}

function close(): void {
  zoomed.value = null;
}
</script>

<template>
  <span class="rich-content">
    <template v-for="(part, index) in parts" :key="index">
      <span v-if="part.kind === 'text'" class="rich-text">{{ part.text }}</span>
      <img
        v-else
        class="rich-image"
        :src="part.src"
        :alt="part.alt"
        loading="lazy"
        decoding="async"
        :class="{ zoomable }"
        @click.stop="zoom(part.src, part.alt)"
      />
    </template>
  </span>
  <Teleport to="body">
    <div v-if="zoomed" class="rich-image-overlay" role="dialog" aria-modal="true" aria-label="图片预览" @click="close">
      <img :src="zoomed.src" :alt="zoomed.alt" class="rich-image-preview" />
      <button type="button" class="rich-image-close" aria-label="关闭图片预览" @click="close">关闭</button>
    </div>
  </Teleport>
</template>
