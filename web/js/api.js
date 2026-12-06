// Thin API layer over the Go mock service. Every failure is normalised into
// an Error carrying `atStep` and `dataSource` so the audit log can record
// where the orientation-phase processing broke and where data came from.

export class ApiClient {
  constructor(base, fetcher) {
    this.base = base || '';
    this.fetcher = fetcher || ((...args) => fetch(...args));
  }

  async _request(path, { token, atStep }) {
    let resp;
    try {
      resp = await this.fetcher(this.base + path, {
        headers: { Accept: 'application/json' },
      });
    } catch (networkErr) {
      const err = new Error(`network failure at ${atStep}: ${networkErr.message}`);
      err.atStep = atStep;
      err.dataSource = this.base + path;
      err.cause = networkErr;
      throw err;
    }

    const dataSource = resp.headers.get('X-Data-Source') || this.base + path;
    if (!resp.ok) {
      let body = {};
      try {
        body = await resp.json();
      } catch {
        // Non-JSON error body: keep the HTTP-level information.
      }
      const err = new Error(
        body.error || `HTTP ${resp.status} at ${atStep}`,
      );
      err.atStep = body.atStep || atStep;
      err.dataSource = dataSource;
      err.status = resp.status;
      throw err;
    }

    try {
      const data = await resp.json();
      return {
        data,
        dataSource,
        version: resp.headers.get('X-Version') || data.version,
        token,
      };
    } catch (parseErr) {
      const err = new Error(`response parse failure at ${atStep}: ${parseErr.message}`);
      err.atStep = 'response-parse';
      err.dataSource = dataSource;
      throw err;
    }
  }

  fetchSample({ filter, phase, token }) {
    const q = new URLSearchParams({ channel: filter, phase });
    return this._request(`/api/sample?${q}`, {
      token,
      atStep: 'fetch-sample',
    });
  }

  fetchVersionEvent({ filter, phase, token }) {
    const q = new URLSearchParams({ channel: filter, phase });
    return this._request(`/api/version-event?${q}`, {
      token,
      atStep: 'background-version',
    });
  }
}
