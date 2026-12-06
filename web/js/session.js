// Session store: current step and unsubmitted notes are preserved across
// orientation changes, filter switches and accidental touches. State is
// mirrored to localStorage so a reload mid-exhibit does not lose work.

const STORAGE_KEY = 'exhibit-control-session-v1';

export class SessionStore extends EventTarget {
  constructor(steps, storage) {
    super();
    this.storage = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    this.steps = steps.map((s) => ({ ...s }));
    this.currentStepId = this.steps[0]?.id ?? null;
    this.notes = {};
    this.confirmed = {};
    this._restore();
  }

  _restore() {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved.currentStepId && this.steps.some((s) => s.id === saved.currentStepId)) {
        this.currentStepId = saved.currentStepId;
      }
      this.notes = saved.notes || {};
      this.confirmed = saved.confirmed || {};
    } catch {
      // Corrupt cache: start fresh rather than blocking the exhibit.
    }
  }

  _persist() {
    if (!this.storage) return;
    this.storage.setItem(STORAGE_KEY, JSON.stringify({
      currentStepId: this.currentStepId,
      notes: this.notes,
      confirmed: this.confirmed,
    }));
  }

  get currentIndex() {
    return this.steps.findIndex((s) => s.id === this.currentStepId);
  }

  get currentStep() {
    return this.steps[this.currentIndex] || null;
  }

  // Step navigation refuses to move while a rotation is settling, so a
  // mis-touch during rotation cannot change the current step.
  goToStep(stepId, blockReason) {
    if (blockReason) {
      this.emit('stepblocked', { wanted: stepId, reason: blockReason });
      return false;
    }
    if (!this.steps.some((s) => s.id === stepId)) return false;
    if (stepId === this.currentStepId) return true;
    this.currentStepId = stepId;
    this._persist();
    this.emit('stepchange', { stepId });
    return true;
  }

  next(blockReason) {
    const idx = this.currentIndex;
    const target = this.steps[idx + 1];
    if (!target) return false;
    return this.goToStep(target.id, blockReason);
  }

  prev(blockReason) {
    const idx = this.currentIndex;
    const target = this.steps[idx - 1];
    if (!target) return false;
    return this.goToStep(target.id, blockReason);
  }

  // Draft text is saved on every keystroke; only confirmStep promotes a note
  // to "submitted", so orientation switches keep unsubmitted explanations.
  saveNote(stepId, text) {
    this.notes[stepId] = text;
    this._persist();
    this.emit('notechange', { stepId, text });
  }

  noteFor(stepId) {
    return this.notes[stepId] || '';
  }

  confirmStep(stepId) {
    const text = (this.notes[stepId] || '').trim();
    if (!text) {
      this.emit('confirmrejected', { stepId, reason: 'empty-note' });
      return false;
    }
    this.confirmed[stepId] = {
      note: text,
      at: new Date().toISOString(),
    };
    this._persist();
    this.emit('confirmed', { stepId, result: this.confirmed[stepId] });
    return true;
  }

  isConfirmed(stepId) {
    return Boolean(this.confirmed[stepId]);
  }

  // Filter change archives the old run but keeps drafts usable for review.
  archiveForFilter(newFilter) {
    const archived = {
      filter: newFilter,
      currentStepId: this.currentStepId,
      notes: { ...this.notes },
      confirmed: { ...this.confirmed },
      at: new Date().toISOString(),
    };
    this.emit('archived', archived);
    return archived;
  }

  reset(steps) {
    this.steps = steps.map((s) => ({ ...s }));
    this.currentStepId = this.steps[0]?.id ?? null;
    this.notes = {};
    this.confirmed = {};
    this._persist();
    this.emit('reset', { stepId: this.currentStepId });
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}
