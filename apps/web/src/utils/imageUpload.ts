const ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
/** 与后端 D1 兜底上限保持一致，压缩后即使没有启用 R2 也能保存。 */
const TARGET_BYTES = 650_000;
const MAX_EDGE = 1600;
const MAX_INPUT_BYTES = 20 * 1024 * 1024;

export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/avif';

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('无法读取这张图片，请换一张试试'));
    image.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
}

/**
 * 上传前处理：
 * - 小于 650KB 的图片原样上传；
 * - 大图压缩为 WebP（最长边 1600px），保证默认的 D1 存储也能放下；
 * - GIF 保留动画，不重新编码。
 */
export async function prepareImageForUpload(file: File): Promise<File> {
  if (file.type && !ALLOWED_TYPES.has(file.type)) {
    throw new Error('仅支持 PNG、JPEG、WebP、GIF、AVIF 图片');
  }
  if (file.size === 0) throw new Error('图片文件为空');
  if (file.size > MAX_INPUT_BYTES) throw new Error('图片不能超过 20MB');
  if (file.size <= TARGET_BYTES || file.type === 'image/gif') return file;

  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url);
    let edge = Math.min(MAX_EDGE, Math.max(image.naturalWidth, image.naturalHeight));
    const qualities = [0.9, 0.82, 0.74, 0.66, 0.58];
    for (const quality of qualities) {
      const scale = edge / Math.max(image.naturalWidth, image.naturalHeight);
      const width = Math.max(1, Math.round(image.naturalWidth * scale));
      const height = Math.max(1, Math.round(image.naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('当前浏览器无法压缩图片');
      context.drawImage(image, 0, 0, width, height);
      const blob = await canvasToBlob(canvas, quality);
      if (blob && blob.size <= TARGET_BYTES) {
        const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';
        return new File([blob], `${baseName}.webp`, { type: 'image/webp' });
      }
      edge = Math.round(edge * 0.82);
    }
    throw new Error('图片压缩后仍过大，请裁剪后再试');
  } finally {
    URL.revokeObjectURL(url);
  }
}
