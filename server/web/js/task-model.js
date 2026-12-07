// 解码任务的阶段枚举与状态机。
//
// 阶段必须能区分「尚未开始」与「真实解码中」：
// IDLE 是从未启动，PENDING 已入队等待，FETCHING / WEBCODECS / NATIVE 都属于
// 真实解码中的子阶段，UI 据此展示不同提示。

export const Stage = Object.freeze({
  IDLE: 'idle',             // 尚未开始
  PENDING: 'pending',       // 已排队，等待空闲槽
  FETCHING: 'fetching',     // 拉取源数据中（真实解码中）
  WEBCODECS: 'webcodecs',   // WebCodecs 解码中（真实解码中）
  NATIVE: 'native',         // 原生 createImageBitmap 解码中（真实解码中）
  SUCCEEDED: 'succeeded',   // 解码完成
  FAILED: 'failed',         // 解码失败
  CANCELED: 'canceled',     // 用户取消
});

// 终态：只有终态任务可以被重试/重新选择尺寸。
const TERMINAL_STAGES = new Set([Stage.SUCCEEDED, Stage.FAILED, Stage.CANCELED]);

// 真实解码中（UI 显示进度而不是「尚未开始」）。
const ACTIVE_STAGES = new Set([
  Stage.PENDING,
  Stage.FETCHING,
  Stage.WEBCODECS,
  Stage.NATIVE,
]);

export function isTerminal(stage) {
  return TERMINAL_STAGES.has(stage);
}

export function isActive(stage) {
  return ACTIVE_STAGES.has(stage);
}

export function isRunning(stage) {
  return stage === Stage.FETCHING || stage === Stage.WEBCODECS || stage === Stage.NATIVE;
}

export const StageLabel = Object.freeze({
  [Stage.IDLE]: '尚未开始',
  [Stage.PENDING]: '排队中',
  [Stage.FETCHING]: '拉取数据中…',
  [Stage.WEBCODECS]: 'WebCodecs 解码中…',
  [Stage.NATIVE]: '原生 API 解码中…',
  [Stage.SUCCEEDED]: '解码完成',
  [Stage.FAILED]: '解码失败',
  [Stage.CANCELED]: '已取消',
});

// 可选输出尺寸（最长边像素），native 表示原始尺寸。
export const SizePreset = Object.freeze({
  NATIVE: 'native',
  P128: '128',
  P256: '256',
  P512: '512',
});

export const SizeLabel = Object.freeze({
  [SizePreset.NATIVE]: '原始尺寸',
  [SizePreset.P128]: '最长边 128',
  [SizePreset.P256]: '最长边 256',
  [SizePreset.P512]: '最长边 512',
});

export const SizeOrder = Object.freeze([
  SizePreset.NATIVE,
  SizePreset.P128,
  SizePreset.P256,
  SizePreset.P512,
]);

// 根据原图宽高与预设，计算目标宽高（保持比例，不放大）。
export function resolveDimensions(naturalWidth, naturalHeight, preset) {
  if (preset === SizePreset.NATIVE) {
    return { width: naturalWidth, height: naturalHeight };
  }
  const maxEdge = Number(preset);
  const longest = Math.max(naturalWidth, naturalHeight);
  if (longest <= maxEdge) {
    return { width: naturalWidth, height: naturalHeight };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(naturalWidth * scale)),
    height: Math.max(1, Math.round(naturalHeight * scale)),
  };
}

// 任务记录：尺寸、来源、阶段以及结果/错误信息全部留痕。
export function createTask(id, source) {
  return {
    id,
    source,              // { name, url, kind }
    stage: Stage.IDLE,
    sizePreset: SizePreset.NATIVE,
    engine: null,        // 'webcodecs' | 'native'
    naturalWidth: null,
    naturalHeight: null,
    outputWidth: null,
    outputHeight: null,
    previewUrl: null,    // 由 ResourceBag 管理的 Object URL
    errorMessage: null,
    attempts: 0,         // 实际发起的解码次数（重试递增）
    batchId: null,       // 所属批次，切换批次后旧结果靠它隔离
    updatedAt: 0,
  };
}
