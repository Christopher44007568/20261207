// Shared context menu used by touch long press, mouse right click and the
// keyboard menu key, so every input path reaches the same actions.
export class ContextMenu {
  constructor(menuEl, { onAction }) {
    this.menuEl = menuEl;
    this.onAction = onAction;
    this.target = null;

    this.menuEl.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-action]');
      if (!button || !this.target) return;
      this.onAction(button.dataset.action, this.target.item, this.target);
      this.close();
    });
    document.addEventListener('pointerdown', (event) => {
      if (!this.menuEl.hidden && !this.menuEl.contains(event.target)) this.close();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') this.close();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.close();
    });
  }

  openAt(x, y, item) {
    this.target = { item, x, y };
    this.menuEl.hidden = false;
    const width = this.menuEl.offsetWidth || 200;
    const left = Math.min(x, window.innerWidth - width - 8);
    const top = Math.min(y, window.innerHeight - this.menuEl.offsetHeight - 8);
    this.menuEl.style.left = `${Math.max(8, left)}px`;
    this.menuEl.style.top = `${Math.max(8, top)}px`;
    this.menuEl.querySelector('button')?.focus?.();
  }

  openFor(card, item, { keyboard = false } = {}) {
    this.sourceCard = card;
    const rect = card.getBoundingClientRect();
    if (keyboard) {
      this.openAt(rect.left, rect.bottom + 4, item);
    } else {
      this.openAt(rect.left + rect.width / 2, rect.top + rect.height / 2, item);
    }
    this.target.sourceCard = card;
  }

  close() {
    this.target?.sourceCard?.focus?.();
    this.menuEl.hidden = true;
    this.target = null;
  }
}
