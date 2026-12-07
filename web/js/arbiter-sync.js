/*
 * Server synchronization for the arbiter.
 *
 * The Go local service is the durable authority: it stamps every accepted
 * record with a monotonic version and a response time. The page keeps the
 * same records locally and reconciles them whenever the arbitration panel
 * becomes visible again, so the displayed, saved and executed verdicts stay
 * identical.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./arbiter.js'));
  } else {
    factory(root.MediaArbiter);
  }
})(typeof self !== 'undefined' ? self : this, function (MediaArbiter) {
  'use strict';

  const proto = MediaArbiter.prototype;

  proto.attachSync = function (options) {
    this._fetch = options.fetch;
    this._endpoint = options.endpoint;
  };

  /*
   * Load records previously saved by this browser (e.g. localStorage).
   * Server versions are preserved so reconciliation can diff correctly.
   */
  proto.hydrate = function (records) {
    if (!Array.isArray(records)) return;
    this._submitted = this._submitted || new Set();
    records.forEach((rec) => {
      this.records.push(rec);
      if (rec.dedupKey) this._dedup.set(rec.dedupKey, rec);
      if (typeof rec.version === 'number') this._submitted.add(rec.id);
      if (typeof rec.version === 'number' && rec.version > this._latestServerVersion) {
        this._latestServerVersion = rec.version;
      }
    });
    this.emit('hydrated', this.records.slice());
  };

  /*
   * Submit one canonical record. The service response carries the assigned
   * version and response time; the local record is updated in place so the
   * UI and persistence show exactly what the service stored.
   */
  proto.submit = async function (rec) {
    if (!this._fetch) throw new Error('sync not attached');
    if (this._inflight && this._inflight.has(rec.id)) {
      return this._inflight.get(rec.id);
    }
    if (this._submitted && this._submitted.has(rec.id)) {
      return { record: rec, responseTime: rec.responseTime, service: rec.service, deduped: true };
    }
    this._inflight = this._inflight || new Map();
    const task = this._doSubmit(rec).finally(() => this._inflight.delete(rec.id));
    this._inflight.set(rec.id, task);
    return task;
  };

  proto._doSubmit = async function (rec) {
    const res = await this._fetch(this._endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(rec),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error('arbitration submit failed: ' + res.status + ' ' + text);
    }
    const body = await res.json();
    this._submitted = this._submitted || new Set();
    this._submitted.add(rec.id);
    this._applyServerRecord(body.record, body.responseTime, body.service);
    return body;
  };

  proto._applyServerRecord = function (serverRec, responseTime, service) {
    const local = this.records.find((r) => r.id === serverRec.id);
    const target = local || serverRec;
    Object.assign(target, serverRec, {
      service: service || target.service,
      responseTime: responseTime || target.responseTime,
    });
    if (!local) this.records.push(target);
    if (target.dedupKey) this._dedup.set(target.dedupKey, target);
    if (serverRec.version > this._latestServerVersion) {
      this._latestServerVersion = serverRec.version;
    }
    this.emit('synced', target);
  };

  /*
   * Pull everything the service has assigned after the version we know.
   * Returns a reconciliation report listing records whose local verdict
   * disagrees with the stored one (should be empty in correct operation).
   */
  proto.reconcile = async function () {
    if (!this._fetch) throw new Error('sync not attached');
    const url = this._endpoint + '?after=' + this._latestServerVersion;
    const res = await this._fetch(url);
    if (!res.ok) throw new Error('arbitration fetch failed: ' + res.status);
    const body = await res.json();

    const mismatches = [];
    body.records.forEach((serverRec) => {
      const local = this.records.find((r) => r.id === serverRec.id);
      if (local && local.verdict !== serverRec.verdict) {
        mismatches.push({ id: serverRec.id, local, server: serverRec });
      }
      this._applyServerRecord(serverRec, body.responseTime, body.service);
    });
    if (body.latest > this._latestServerVersion) {
      this._latestServerVersion = body.latest;
    }
    const report = {
      responseTime: body.responseTime,
      service: body.service,
      latest: body.latest,
      mismatches,
      records: this.records.slice(),
    };
    this.emit('reconciled', report);
    return report;
  };

  proto.latestServerVersion = function () {
    return this._latestServerVersion;
  };

  return MediaArbiter;
});
