<script setup lang="ts">
import { ref } from 'vue';
import { mediaApi } from '../api';
import type { MediaAsset } from '../types';
import { useToast } from '../composables/useToast';
import { IMAGE_ACCEPT, prepareImageForUpload } from '../utils/imageUpload';

const props = withDefaults(defineProps<{ label?: string; disabled?: boolean }>(), {
  label: '插入图片',
  disabled: false,
});
const emit = defineEmits<{ uploaded: [asset: MediaAsset] }>();

const toast = useToast();
const input = ref<HTMLInputElement | null>(null);
const uploading = ref(false);

function pick(): void {
  if (props.disabled || uploading.value) return;
  input.value?.click();
}

async function onChange(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement;
  const picked = target.files?.[0];
  if (!picked) return;
  uploading.value = true;
  try {
    const file = await prepareImageForUpload(picked);
    const result = await mediaApi.upload(file);
    emit('uploaded', result.data);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '图片上传失败');
  } finally {
    uploading.value = false;
    target.value = '';
  }
}
</script>

<template>
  <button class="btn btn-sm btn-ghost" type="button" :disabled="disabled || uploading" @click="pick">
    {{ uploading ? '上传中…' : label }}
  </button>
  <input ref="input" type="file" :accept="IMAGE_ACCEPT" style="display: none" @change="onChange" />
</template>
