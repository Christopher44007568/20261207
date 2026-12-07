// 屏幕阅读器播报：通过 aria-live 区域播报暂定位置与最终位置。

export class Announcer {
  constructor(el) {
    this.el = el;
  }

  say(message) {
    // 清空再写入，确保相同文本也会被重新播报。
    this.el.textContent = "";
    requestAnimationFrame(() => {
      this.el.textContent = message;
    });
  }

  positionText(itemLabel, index, total, groupTitle) {
    return `「${itemLabel}」第 ${index + 1} 位，共 ${total} 项，分组「${groupTitle}」`;
  }

  tentative(itemLabel, index, total, groupTitle) {
    this.say(`暂定位置：${this.positionText(itemLabel, index, total, groupTitle)}`);
  }

  final(itemLabel, index, total, groupTitle) {
    this.say(`已放置：${this.positionText(itemLabel, index, total, groupTitle)}`);
  }

  canceled(itemLabel) {
    this.say(`已取消拖动，「${itemLabel}」保持原位置`);
  }
}
