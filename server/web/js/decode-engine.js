// 本地图片解码引擎：
//  1. 优先使用 WebCodecs ImageDecoder；
//  2. 不支持或解码失败时回退原生 createImageBitmap；
//  3. 全程响应 AbortSignal，用户取消会中断 fetch 与解码；
//  4. 中间 VideoFrame / ImageDecoder 立即关闭，最终位图与预览 Object URL
//     交给调用方传入的 ResourceBag 统一回收。

import { Stage, resolveDimensions } from './task-model.js';

function abortError(signal) {
  const reason = signal && signal.reason ? signal.reason : new Error('任务已取消');
  return reason instanceof Error ? reason : new Error(String(reason));
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    throw abortError(signal);
  }
}

// 读取编码器输出的第一个关键帧，并保证关闭 VideoFrame / ImageDecoder。
async function decodeWithWebCodecs(platform, buffer, mimeType, bag, signal) {
  const ImageDecoderCtor = platform.ImageDecoder;
  if (!ImageDecoderCtor) {
    return null;
  }
  throwIfAborted(signal);

  let decoder = null;
  let frame = null;
  try {
    const support = await ImageDecoderCtor.isTypeSupported(mimeType);
    if (!support) {
      return null;
    }
    throwIfAborted(signal);

    decoder = bag.track(new ImageDecoderCtor({ data: buffer, type: mimeType }));
    const result = await decoder.decode();
    frame = bag.track(result.image);
    throwIfAborted(signal);

    const bitmap = await platform.createImageBitmap(frame);
    return { bitmap, engine: 'webcodecs' };
  } catch (error) {
    if (signal && signal.aborted) {
      throw abortError(signal);
    }
    // WebCodecs 对某些容器可能拒绝，交由原生路径兜底。
    if (error && error.name === 'EncodingError') {
      return null;
    }
    throw error;
  } finally {
    if (frame) {
      frame.close();
      bag.untrack(frame);
    }
    if (decoder) {
      decoder.close();
      bag.untrack(decoder);
    }
  }
}

async function decodeWithNative(platform, blob, signal) {
  throwIfAborted(signal);
  const bitmap = await platform.createImageBitmap(blob);
  return { bitmap, engine: 'native' };
}

// 按预设缩放（不放大），关闭输入位图并同步更新资源袋，返回最终位图。
async function resizeBitmap(platform, sourceBitmap, dimensions, signal, bag) {
  if (
    sourceBitmap.width === dimensions.width &&
    sourceBitmap.height === dimensions.height
  ) {
    return sourceBitmap;
  }
  throwIfAborted(signal);
  const resized = await platform.createImageBitmap(sourceBitmap, {
    resizeWidth: dimensions.width,
    resizeHeight: dimensions.height,
    resizeQuality: 'high',
  });
  sourceBitmap.close();
  bag.untrack(sourceBitmap);
  return resized;
}

/**
 * 执行一次完整解码。
 * @param {object} deps 注入的平台能力：fetch、URL、createImageBitmap、ImageDecoder
 * @param {object} source { url, mimeType? }
 * @param {string} sizePreset
 * @param {ResourceBag} bag 该任务的资源袋
 * @param {AbortSignal} signal
 * @param {(stage: string) => void} [onStage]
 */
export async function decodeImageSource(deps, source, sizePreset, bag, signal, onStage) {
  const emit = (stage) => {
    if (typeof onStage === 'function') {
      onStage(stage);
    }
  };

  throwIfAborted(signal);
  emit(Stage.FETCHING);

  const response = await deps.fetch(source.url, { signal });
  if (!response.ok) {
    throw new Error(`源地址返回 HTTP ${response.status}`);
  }
  const blob = await response.blob();
  throwIfAborted(signal);

  const mimeType = source.mimeType || blob.type || 'image/png';
  const buffer = await blob.arrayBuffer();
  throwIfAborted(signal);

  let decoded = null;
  if (deps.ImageDecoder) {
    emit(Stage.WEBCODECS);
    decoded = await decodeWithWebCodecs(deps, buffer, mimeType, bag, signal);
  }
  if (!decoded) {
    emit(Stage.NATIVE);
    decoded = await decodeWithNative(deps, blob, signal);
  }

  throwIfAborted(signal);
  let bitmap = bag.track(decoded.bitmap);
  const naturalWidth = bitmap.width;
  const naturalHeight = bitmap.height;
  const dimensions = resolveDimensions(naturalWidth, naturalHeight, sizePreset);
  bitmap = await resizeBitmap(deps, bitmap, dimensions, signal, bag);
  bag.track(bitmap);

  throwIfAborted(signal);
  // 预览地址同样登记在资源袋，释放时 revoke。
  const previewUrl = bag.createObjectUrl(bitmap);

  return {
    engine: decoded.engine,
    naturalWidth,
    naturalHeight,
    outputWidth: bitmap.width,
    outputHeight: bitmap.height,
    bitmap,
    previewUrl,
  };
}
