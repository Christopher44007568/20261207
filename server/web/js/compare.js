// 两张解码结果的对比摘要，纯函数、无 DOM 依赖。

import { Stage, SizeLabel } from './task-model.js';

export function canCompare(task) {
  return Boolean(task) && task.stage === Stage.SUCCEEDED && Boolean(task.previewUrl);
}

function dimensionText(task) {
  return `${task.outputWidth}×${task.outputHeight}`;
}

// 逐字段生成对比行；值相同标记 equal，不同给出 a/b 两侧的值。
export function buildComparison(taskA, taskB) {
  if (!canCompare(taskA) || !canCompare(taskB)) {
    throw new Error('只有解码完成的任务可以参与对比');
  }

  const rows = [
    {
      key: 'source',
      label: '来源',
      a: taskA.source.name,
      b: taskB.source.name,
      equal: taskA.source.url === taskB.source.url,
    },
    {
      key: 'sizePreset',
      label: '尺寸选择',
      a: SizeLabel[taskA.sizePreset],
      b: SizeLabel[taskB.sizePreset],
      equal: taskA.sizePreset === taskB.sizePreset,
    },
    {
      key: 'natural',
      label: '原始分辨率',
      a: `${taskA.naturalWidth}×${taskA.naturalHeight}`,
      b: `${taskB.naturalWidth}×${taskB.naturalHeight}`,
      equal:
        taskA.naturalWidth === taskB.naturalWidth &&
        taskA.naturalHeight === taskB.naturalHeight,
    },
    {
      key: 'output',
      label: '输出分辨率',
      a: dimensionText(taskA),
      b: dimensionText(taskB),
      equal:
        taskA.outputWidth === taskB.outputWidth &&
        taskA.outputHeight === taskB.outputHeight,
    },
    {
      key: 'engine',
      label: '解码引擎',
      a: taskA.engine,
      b: taskB.engine,
      equal: taskA.engine === taskB.engine,
    },
    {
      key: 'attempts',
      label: '解码次数',
      a: String(taskA.attempts),
      b: String(taskB.attempts),
      equal: taskA.attempts === taskB.attempts,
    },
  ];

  return {
    a: taskA,
    b: taskB,
    rows,
    differing: rows.filter((row) => !row.equal).length,
  };
}
