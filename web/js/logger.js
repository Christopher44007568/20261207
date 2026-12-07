import { verifyOwnership } from './gestures/logic.js';

export class EventLogger {
  constructor(listEl) {
    this.listEl = listEl;
  }

  log(message, tone = '') {
    const li = document.createElement('li');
    const time = new Date().toLocaleTimeString();
    li.className = tone;
    li.innerHTML = `<span class="kind">[${time}]</span> ${message}`;
    this.listEl.prepend(li);
    while (this.listEl.children.length > 60) {
      this.listEl.lastChild.remove();
    }
  }

  // The late-result audit happens here too: before restoring unfinished
  // content, the response owner must match the original gesture owner.
  logActionResult(action, itemId, session, result) {
    if (result.applied) {
      const trusted = verifyOwnership(session, result.payload.owner, session.id);
      this.log(`${action} 结果已应用：${itemId}，归属核对=${trusted ? '通过' : '拒绝'}`, trusted ? 'ok' : 'cancel');
      return;
    }
    if (result.reason === 'owner-mismatch-or-superseded') {
      this.log(`${action} 迟到结果被丢弃：${itemId}（原归属=${session.owner}，会话已切换或归属不符）`, 'cancel');
    } else {
      this.log(`${action} 失败：${itemId} —— ${result.error?.message ?? '未知错误'}（保留现有内容，可重试）`, 'cancel');
    }
  }

  clear() {
    this.listEl.innerHTML = '';
  }
}
