import * as api from "./api.js";

const ENTRY = "timeline-detail";

// DetailPanel 负责一次“横向时环节”：打开详情即创建本轮环节，
// 返回即关闭并释放只服务本轮的资源。
export class DetailPanel {
  constructor(els) {
    this.els = els;
    this.sessionId = null;
    this.event = null;
    this.onClose = null;

    els.back.addEventListener("click", () => this.close());
    els.save.addEventListener("click", () => this.writeback());
    els.confirm.addEventListener("click", () => this.confirm());
  }

  get open() {
    return !this.els.panel.classList.contains("hidden");
  }

  async show(eventId, viewportQuery) {
    this.event = await api.getEvent(eventId);
    const sess = await api.openSession(ENTRY, viewportQuery);
    this.sessionId = sess.sessionId;
    this.renderOpen();
  }

  renderOpen() {
    const ev = this.event;
    const p = (n) => String(n).padStart(2, "0");
    const fmt = (ts) => {
      const d = new Date(ts);
      return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
    };
    this.els.panel.classList.remove("hidden");
    this.els.title.textContent = ev.title;
    this.els.body.innerHTML = "";
    const rows = [
      ["稳定 ID", ev.id],
      ["负责人", ev.owner],
      ["类型", ev.kind],
      ["状态", ev.status],
      ["开始", fmt(ev.startAt)],
      ["结束", fmt(ev.endAt)],
      ["更新", fmt(ev.updatedAt)],
      ["说明", ev.detail],
    ];
    for (const [k, v] of rows) {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      this.els.body.append(dt, dd);
    }
    this.els.statusSelect.value = ev.status;
    this.els.confirm.disabled = true;
    this.setState("环节已创建（open），资源仅服务本轮。", false);
  }

  // 后台数据写回：数据已落库，但环节保持 writeback_pending，
  // 用户尚未确认之前绝不标记成功。
  async writeback() {
    if (!this.sessionId) return;
    this.els.save.disabled = true;
    this.setState("后台写回中…", false);
    try {
      const payload = { ...this.event, status: this.els.statusSelect.value };
      await api.saveEvent(this.event.id, payload);
      const resp = await api.writeback(this.sessionId, payload);
      this.event = payload;
      this.els.confirm.disabled = false;
      this.setState(
        `数据已写回，环节状态=${resp.session.status}；等待用户确认，尚未成功。`,
        false
      );
    } catch (err) {
      this.setState(`写回失败：${err.message}`, false);
      this.els.save.disabled = false;
    }
  }

  async confirm() {
    if (!this.sessionId) return;
    const resp = await api.confirmSession(this.sessionId);
    this.els.confirm.disabled = true;
    this.els.save.disabled = false;
    this.setState(`用户已确认，环节状态=${resp.session.status}（成功）。`, true);
  }

  setState(text, success) {
    this.els.state.textContent = text;
    this.els.state.classList.toggle("success", Boolean(success));
  }

  // 关闭环节并撤掉本轮资源，然后通知主视图恢复时间点。
  async close() {
    const sessionId = this.sessionId;
    this.sessionId = null;
    this.event = null;
    this.els.panel.classList.add("hidden");
    if (sessionId) {
      try {
        await api.closeSession(sessionId);
      } catch {
        // 服务端关闭是幂等的；忽略竞态下的重复关闭。
      }
    }
    this.onClose?.();
  }
}
