// OfflineStageController keeps UI stage ownership explicit. A stage that has
// been unmounted never accepts a result into visible state; the result is only
// handed to the append-only audit sink.

let stageSequence = 0;

export class StageController {
  constructor({ entryId, stageId, audit, now = () => Date.now() } = {}) {
    stageSequence += 1;
    this.entryId = entryId || `entry-${stageSequence}`;
    this.stageId = stageId || `stage-${this.entryId}-${stageSequence}`;
    this.auditSink = audit || (async () => {});
    this.now = now;
    this.eventSequence = 0;
    this.mounted = true;
    this.unmountedAt = null;
    this.results = [];
    this.completion = null;
    this.auditOnlyResults = [];
  }

  async unmount(reason = "component unmounted") {
    if (!this.mounted) return { changed: false };
    this.mounted = false;
    this.unmountedAt = this.now();
    const event = {
      id: this.nextEventID("unmount"),
      kind: "stage.unmounted",
      entryId: this.entryId,
      stageId: this.stageId,
      mounted: false,
      message: `离线变环节已卸载：${reason}`,
      details: { reason, unmountedAt: this.unmountedAt },
    };
    await this.auditSink(event);
    return { changed: true, event };
  }

  // Handles a parallel entry result. Returns auditOnly when the owning stage
  // is gone; callers must not update stage DOM or queue completion from it.
  async handleResult(result) {
    if (!this.mounted) {
      const event = {
        id: this.nextEventID("late"),
        kind: "stage.late_result",
        entryId: this.entryId,
        stageId: this.stageId,
        mounted: false,
        message: "离线变环节卸载后到达的结果只能记入审计",
        details: sanitizeResult(result),
      };
      await this.auditSink(event);
      this.auditOnlyResults.push(result);
      return { accepted: false, auditOnly: true, event };
    }
    this.results.push(result);
    return { accepted: true, auditOnly: false };
  }

  nextEventID(prefix) {
    this.eventSequence += 1;
    return `aud-${prefix}-${this.stageId}-${this.eventSequence}-${this.now()}`;
  }

  // Completion is allowed only with a real durable disk receipt.
  markComplete(summary) {
    const receipt = summary?.disk;
    if (!summary?.persisted || !receipt?.synced || !receipt.path || !receipt.sha256) {
      const error = new Error("缺少真实落盘回执，离线变环节不能显示完成");
      error.code = "disk_receipt_required";
      throw error;
    }
    if (!this.mounted) {
      return { complete: false, auditOnly: true };
    }
    this.completion = {
      completedAt: this.now(),
      disk: {
        path: receipt.path,
        bytes: receipt.bytes,
        sha256: receipt.sha256,
        savedAt: receipt.savedAt,
        synced: receipt.synced,
      },
      remaining: summary.remaining ?? null,
      settled: summary.settled ?? false,
    };
    return { complete: true, completion: this.completion };
  }
}

export function canShowStageComplete(summary) {
  return Boolean(
    summary &&
      summary.persisted === true &&
      summary.settled === true &&
      (summary.remaining ?? 1) === 0 &&
      summary.disk?.synced === true &&
      summary.disk?.path &&
      summary.disk?.sha256
  );
}

function sanitizeResult(result) {
  if (result === null || typeof result !== "object") return { value: result };
  try {
    return JSON.parse(JSON.stringify(result));
  } catch {
    return { type: typeof result, note: "unserializable late result" };
  }
}
