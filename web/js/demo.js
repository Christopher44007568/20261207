// Guided scenario scripts that drive the real engine + Go transport and the
// IndexedDB store. Used by the sidebar demo buttons and the one-click tour.

import { sleep } from './util.js';
import { Priority, Status } from './engine.js';

async function waitUntil(predicate, { timeoutMs = 8000, intervalMs = 40, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await sleep(intervalMs);
  }
  throw new Error(`演示等待超时：${label}`);
}

async function requestStatus(ctx, id) {
  return (await ctx.db.get('requests', id))?.status;
}

const scenarios = {
  // 1) Two injected retryable failures (Go seed: notes/meeting failFirstN=2),
  //    then success with the same requestId -> exactly one commit.
  async retry(ctx) {
    await ctx.selectTarget('notes/meeting');
    await ctx.switchTab('retries');
    ctx.toast('失败重试演示：notes/meeting 已注入「前 2 次可重试失败」，观察退避与幂等', 'warn');
    const doc = await ctx.db.get('docs', 'notes/meeting');
    const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const req = await ctx.engine.enqueue({
      target: 'notes/meeting',
      content: `【失败重试演示 ${stamp}】同一 requestId 重试，最终只写入一次。`,
      priority: Priority.HIGH,
      baseRev: doc?.rev ?? 1,
    });
    await waitUntil(async () => {
      const status = await requestStatus(ctx, req.id);
      return status === Status.DELIVERED || status === Status.FAILED;
    }, { timeoutMs: 12000, label: 'retry scenario completion' });
    const rec = await ctx.db.get('requests', req.id);
    if (rec.status !== Status.DELIVERED) throw new Error('重试演示未成功：' + rec.lastError?.code);
    ctx.toast(`重试演示完成：第 ${rec.attempts} 次尝试成功，账本仅 1 条记录（rev ${rec.committedRev}）`, 'success');
  },

  // 2) Several backdated low drafts plus a fresh high: aging score promotes
  //    the oldest low first, proving highs cannot permanently block drafts.
  async aging(ctx) {
    await ctx.selectTarget('draft/inbox');
    await ctx.switchTab('requests');
    const engine = ctx.engine;
    const oldAging = { step: engine.agingStepMs, starve: engine.starveMs };
    engine.agingStepMs = 350;
    engine.starveMs = 1600;
    try {
      const now = Date.now();
      const ids = [];
      const backdates = [2600, 2100, 1500, 900];
      for (let i = 0; i < backdates.length; i += 1) {
        const req = await engine.enqueue({
          target: 'draft/inbox',
          content: `【老化草稿 ${i + 1}】等待较久的低优先级想法`,
          priority: Priority.LOW,
          baseRev: null,
          createdAt: now - backdates[i],
        });
        ids.push(req.id);
        await sleep(30);
      }
      const high = await engine.enqueue({
        target: 'draft/inbox',
        content: '【新到高优先级保存】应在老化草稿之后（或与最老草稿按仲裁分排序）',
        priority: Priority.HIGH,
        baseRev: null,
      });
      ids.push(high.id);
      await waitUntil(async () =>
        (await Promise.all(ids.map((id) => requestStatus(ctx, id)))).every((s) => s === Status.DELIVERED),
      { timeoutMs: 10000, label: 'aging queue drain' });
      const oldest = await ctx.db.get('requests', ids[0]);
      const highRec = await ctx.db.get('requests', high.id);
      ctx.toast(`老化公平演示：最老草稿提交 rev ${oldest.committedRev}，新高优先级 rev ${highRec.committedRev}；仲裁分见队列条`, 'success');
    } finally {
      engine.agingStepMs = oldAging.step;
      engine.starveMs = oldAging.starve;
    }
  },

  // 3) Slow read on A, switch to B and confirm B; A's late response is
  //    archived read-only; B's final confirmation takes precedence.
  async switch(ctx) {
    const A = 'notes/daily';
    const B = 'project/plan';
    await ctx.transport.setFaults({ target: A, config: { mode: 'slow', slowMs: 2200 } });
    try {
      await ctx.selectTarget(A);
      ctx.toast('切换竞速：对 notes/daily 发起慢读取（2.2s），随即切换目标…', 'warn');
      const pendingA = ctx.engine.viewRead(A);
      await sleep(350);

      await ctx.selectTarget(B);
      ctx.toast('已切换到 project/plan：B 的读取与最终确认优先完成');
      const readB = await ctx.engine.viewRead(B);
      if (!readB.accepted) throw new Error('B 读取应被接受');

      const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      const finalContent = `【最终确认 ${stamp}】project/plan 的确认内容，优先于一切后到响应。`;
      ctx.setComposer(finalContent);
      const docB = await ctx.db.get('docs', B);
      const confirm = await ctx.engine.confirmWrite(B, finalContent, docB?.rev ?? 0);
      await waitUntil(async () => (await requestStatus(ctx, confirm.id)) === Status.DELIVERED,
        { timeoutMs: 8000, label: 'B final confirm' });

      const resultA = await pendingA;
      if (!resultA.archived) throw new Error('A 的旧代次响应应归档为只读');
      await ctx.switchTab('readonly');
      ctx.toast('A 的后到响应已转为只读记录；B 的最终确认已提交（最高版本优先）', 'success');
      return resultA.record.id;
    } finally {
      await ctx.transport.setFaults({ target: A, config: { mode: 'none', failFirstN: 0, slowMs: 0 } });
    }
  },

  // 4) A low draft holds the bounded lock section while a high save arrives;
  //    after the low commits the high finds a stale lock version and the
  //    engine preserves both sides and opens the merge workspace.
  async race(ctx) {
    const target = 'notes/daily';
    await ctx.transport.setFaults({ target, config: { mode: 'slow', slowMs: 1500 } });
    try {
      await ctx.selectTarget(target);
      await ctx.switchTab('requests');
      const doc = await ctx.db.get('docs', target);
      const baseRev = doc?.rev ?? 1;
      const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });

      const low = await ctx.engine.enqueue({
        target,
        content: `【低优先级草稿 ${stamp}】先进入有界临界区（慢执行 1.5s），不会无限持锁。`,
        priority: Priority.LOW,
        baseRev: baseRev,
      });
      await waitUntil(async () => (await requestStatus(ctx, low.id)) === Status.EXECUTING,
        { timeoutMs: 5000, label: 'low request executing' });
      ctx.toast('低优先级草稿已持有目标锁；高优先级保存现在入队并等待这一次有界提交', 'warn');

      const high = await ctx.engine.enqueue({
        target,
        content: `【高优先级保存 ${stamp}】后到的重要内容，基于旧锁版本。`,
        priority: Priority.HIGH,
        baseRev: baseRev,
      });
      await sleep(120);
      const highWhileWaiting = await ctx.db.get('requests', high.id);
      if (highWhileWaiting.status !== Status.QUEUED) {
        // It may already have been claimed if the slow stage finished early;
        // either way the conflict must be produced below.
      }

      await waitUntil(async () => (await requestStatus(ctx, high.id)) === Status.CONFLICT,
        { timeoutMs: 9000, label: 'high request conflict' });
      const highRec = await ctx.db.get('requests', high.id);
      await ctx.transport.setFaults({ target, config: { mode: 'none', failFirstN: 0, slowMs: 0 } });
      await ctx.switchTab('conflicts');
      ctx.toast('高优先级保存没有被草稿无限阻塞：它在一次有界提交后完成仲裁；锁版本冲突，双方版本已保留，请合并', 'warn');
      return highRec.conflictId;
    } finally {
      await ctx.transport.setFaults({ target, config: { mode: 'none', failFirstN: 0, slowMs: 0 } }).catch(() => {});
    }
  },

  // 5) Open a real second panel tab and simulate a remote write event.
  async multitab(ctx) {
    window.open(location.href, '_blank', 'noopener');
    await ctx.engine.simulateRemoteWrite(
      ctx.UI.target,
      `【模拟其他标签页写入 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}】该内容通过锁版本 + BroadcastChannel 同步到本面板。`,
      'tab-other-demo',
    );
    ctx.openModal('多标签页协同已启动', `
      <div class="ro-banner">已在新标签页打开同一个面板（同源 IndexedDB + BroadcastChannel 共享）。</div>
      <ol style="padding-left:20px;line-height:1.9;font-size:13px">
        <li>在新标签页提交高/低优先级请求，「写入请求」「锁状态」「标签身份」会实时更新。</li>
        <li>在一个标签页基于旧版本提交、另一个标签页先写入，可触发冲突并在任一标签页合并。</li>
        <li>关闭任意标签页：Web Locks 自动释放锁，pagehide 通过 sendBeacon 释放 Go 身份，
            IndexedDB 租约心跳超时后由其他标签回收其在途请求（requestId 幂等，不重复写入）。</li>
        <li>也可以在「锁状态」标签点击「释放本页身份」模拟关闭。</li>
      </ol>
      <p class="muted" style="font-size:12px">本页刚模拟了一次其他标签页写入，左侧目标版本号已递增；若用旧内容提交将进入冲突合并。</p>`);
    ctx.refresh();
  },
};

export async function runDemo(name, ctx) {
  if (ctx.UI.demoRunning) {
    ctx.toast('演示正在进行中，请稍候…', 'warn');
    return;
  }
  ctx.UI.demoRunning = true;
  try {
    if (name === 'guided') {
      ctx.toast('一键演示开始：失败重试 → 老化公平 → 切换竞速 → 高低冲突 → 自动合并', 'success');
      await scenarios.retry(ctx);
      await sleep(700);
      await scenarios.aging(ctx);
      await sleep(700);
      await scenarios.switch(ctx);
      await sleep(500);
      const conflictId = await scenarios.race(ctx);
      await sleep(1400);
      if (conflictId) {
        const conflict = await ctx.db.get('conflicts', conflictId);
        const merged = `【一键演示·合并结果】\n融合高优先级保存与低优先级草稿：\n\n我方（高优先级）：\n${conflict.local.content}\n\n对方（先提交的草稿）：\n${conflict.remote.content}`;
        await ctx.engine.submitMerge(conflictId, merged);
        await waitUntil(async () => (await ctx.db.get('conflicts', conflictId))?.status === 'resolved',
          { timeoutMs: 9000, label: 'auto merge commit' });
        await ctx.switchTab('conflicts');
        ctx.toast('演示全流程完成：优先级仲裁、老化公平、幂等重试、代次守卫、冲突双版本与合并提交均已走通', 'success');
      }
      return;
    }
    const scenario = scenarios[name];
    if (!scenario) {
      ctx.toast(`未知演示脚本：${name}`, 'error');
      return;
    }
    await scenario(ctx);
  } catch (err) {
    console.error('[demo] scenario failed', name, err);
    ctx.toast(`演示脚本「${name}」异常：${err.message}`, 'error');
  } finally {
    ctx.UI.demoRunning = false;
    ctx.refresh();
  }
}
