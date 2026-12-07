import { createEventId, nowIso } from './event-contract.js';

export class ConcurrencyConflictError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ConcurrencyConflictError';
    this.details = details;
  }
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value ?? null));
}

export class CheckpointStore {
  constructor(options = {}) {
    this.clock = options.clock ?? nowIso;
    this.idFactory = options.idFactory ?? createEventId;
    this.state = {
      revision: 0,
      contract: {
        eventContractVersion: 2,
        bindingProfile: 'versioned-source-bindings',
        relayKeys: ['catalog:selection->workspace:selection']
      },
      records: new Map(),
      history: []
    };
    this.checkpoints = new Map();
    this.queue = Promise.resolve();
  }

  enqueue(task) {
    const result = this.queue.then(() => task());
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  #appendHistory(type, details) {
    const entry = {
      id: this.idFactory('hist'),
      at: this.clock(),
      type,
      revision: this.state.revision,
      ...details
    };
    this.state.history.push(entry);
    return entry;
  }

  #checkExpectedRevision(expectedRevision) {
    if (expectedRevision !== undefined && expectedRevision !== null && expectedRevision !== this.state.revision) {
      throw new ConcurrencyConflictError(
        `state revision conflict: expected ${expectedRevision}, current ${this.state.revision}`,
        { expectedRevision, currentRevision: this.state.revision }
      );
    }
  }

  getState() {
    return {
      revision: this.state.revision,
      contract: cloneJson(this.state.contract),
      records: [...this.state.records.values()]
        .map((record) => cloneJson(record))
        .sort((a, b) => a.id.localeCompare(b.id)),
      checkpointCount: this.checkpoints.size,
      history: this.state.history.slice(-50).map((entry) => cloneJson(entry))
    };
  }

  listCheckpoints() {
    return [...this.checkpoints.values()]
      .map((checkpoint) => this.#checkpointDto(checkpoint))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  #checkpointDto(checkpoint) {
    return {
      id: checkpoint.id,
      label: checkpoint.label,
      createdAt: checkpoint.createdAt,
      revision: checkpoint.revision,
      contract: cloneJson(checkpoint.contract),
      records: cloneJson(checkpoint.records)
    };
  }

  createCheckpoint(input = {}) {
    return this.enqueue(() => {
      const checkpoint = {
        id: input.id ?? this.idFactory('cp'),
        label: input.label ?? `检查点 ${this.checkpoints.size + 1}`,
        createdAt: this.clock(),
        revision: this.state.revision,
        contract: cloneJson(this.state.contract),
        records: [...this.state.records.values()].map((record) => cloneJson(record))
      };
      this.checkpoints.set(checkpoint.id, checkpoint);
      this.#appendHistory('checkpoint-created', { checkpointId: checkpoint.id, label: checkpoint.label });
      return this.#checkpointDto(checkpoint);
    });
  }

  updateContract(patch = {}, options = {}) {
    return this.enqueue(() => {
      this.#checkExpectedRevision(options.expectedRevision);
      this.state.contract = {
        ...cloneJson(this.state.contract),
        ...cloneJson(patch)
      };
      this.state.revision += 1;
      const history = this.#appendHistory('contract-updated', {
        source: options.source ?? 'component-operation',
        patch: cloneJson(patch)
      });
      return {
        revision: this.state.revision,
        contract: cloneJson(this.state.contract),
        historyId: history.id
      };
    });
  }

  updateRecord(id, value, options = {}) {
    if (!id || typeof id !== 'string') throw new TypeError('record id is required');
    return this.enqueue(() => {
      this.#checkExpectedRevision(options.expectedRevision);
      const existing = this.state.records.get(id);
      const expectedRecordVersion = options.expectedRecordVersion ?? null;
      if (expectedRecordVersion !== null && (existing?.version ?? 0) !== expectedRecordVersion) {
        throw new ConcurrencyConflictError(
          `record "${id}" version conflict: expected ${expectedRecordVersion}, current ${existing?.version ?? 0}`,
          { id, expectedRecordVersion, currentRecordVersion: existing?.version ?? 0 }
        );
      }
      const record = {
        id,
        value: cloneJson(value),
        version: (existing?.version ?? 0) + 1,
        updatedAt: this.clock(),
        source: options.source ?? 'component-self-loop'
      };
      this.state.records.set(id, record);
      this.state.revision += 1;
      const history = this.#appendHistory('record-updated', {
        recordId: id,
        recordVersion: record.version,
        source: record.source
      });
      return { revision: this.state.revision, record: cloneJson(record), historyId: history.id };
    });
  }

  deleteRecord(id, options = {}) {
    return this.enqueue(() => {
      this.#checkExpectedRevision(options.expectedRevision);
      const existed = this.state.records.delete(id);
      if (existed) this.state.revision += 1;
      this.#appendHistory('record-deleted', { recordId: id, existed });
      return { id, deleted: existed, revision: this.state.revision };
    });
  }

  rollback(checkpointId, options = {}) {
    return this.enqueue(() => {
      const checkpoint = this.checkpoints.get(checkpointId);
      if (!checkpoint) throw new Error(`Checkpoint "${checkpointId}" was not found`);
      const checkpointRecords = new Map(checkpoint.records.map((record) => [record.id, record]));
      const mergedRecords = [];
      const preserved = [];
      const restoredRecordIds = [];

      for (const current of this.state.records.values()) {
        const checkpointRecord = checkpointRecords.get(current.id);
        if (!checkpointRecord) {
          mergedRecords.push(cloneJson(current));
          preserved.push({
            id: current.id,
            reason: 'created_after_checkpoint',
            recordVersion: current.version,
            updatedAt: current.updatedAt
          });
          continue;
        }
        const newerThanCheckpoint = current.version > checkpointRecord.version
          || Date.parse(current.updatedAt) > Date.parse(checkpointRecord.updatedAt);
        if (newerThanCheckpoint) {
          mergedRecords.push(cloneJson(current));
          preserved.push({
            id: current.id,
            reason: 'newer_than_checkpoint',
            checkpointVersion: checkpointRecord.version,
            recordVersion: current.version,
            updatedAt: current.updatedAt
          });
        } else {
          mergedRecords.push(cloneJson(checkpointRecord));
          restoredRecordIds.push(current.id);
        }
      }

      for (const checkpointRecord of checkpoint.records) {
        if (!this.state.records.has(checkpointRecord.id)) {
          mergedRecords.push(cloneJson(checkpointRecord));
          restoredRecordIds.push(checkpointRecord.id);
        }
      }

      this.state.records = new Map(mergedRecords.map((record) => [record.id, record]));
      this.state.contract = cloneJson(checkpoint.contract);
      this.state.revision += 1;
      const history = this.#appendHistory('rollback', {
        checkpointId,
        label: checkpoint.label,
        preservedCount: preserved.length,
        restoredRecordIds
      });

      return {
        ok: true,
        checkpointId,
        checkpointLabel: checkpoint.label,
        rollbackRevision: this.state.revision,
        restoredContract: cloneJson(this.state.contract),
        preserved,
        restoredRecordIds,
        records: [...this.state.records.values()].map((record) => cloneJson(record)),
        historyId: history.id
      };
    });
  }
}
