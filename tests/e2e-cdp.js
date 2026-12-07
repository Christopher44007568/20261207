/*
 * Minimal Chrome DevTools Protocol client (zero npm dependencies).
 * Usage: node tests/e2e-cdp.js <ws-endpoint> <page-url>
 */
'use strict';

const http = require('node:http');
const pageUrl = process.argv[3];

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve(JSON.parse(body)));
    }).on('error', reject);
  });
}

async function main(webSocketUrl) {
  const ws = new WebSocket(webSocketUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const events = [];
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    } else if (message.method) {
      events.push(message);
    }
  });

  function send(method, params) {
    const id = nextId++;
    return new Promise((resolve) => {
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }

  function waitFor(method) {
    return new Promise((resolve) => {
      const timer = setInterval(() => {
        const index = events.findIndex((event) => event.method === method);
        if (index >= 0) {
          clearInterval(timer);
          resolve(events.splice(index, 1)[0]);
        }
      }, 20);
    });
  }

  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (result.resultInfo && result.resultInfo.exceptionDetails) {
      throw new Error(JSON.stringify(result.resultInfo.exceptionDetails));
    }
    if (result.result && result.result.exceptionDetails) {
      throw new Error(JSON.stringify(result.result.exceptionDetails));
    }
    return result.result.result.value;
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: pageUrl });
  await waitFor('Page.loadEventFired');
  await new Promise((resolve) => setTimeout(resolve, 300));

  const assertions = [];
  function check(name, actual, expected) {
    const pass = JSON.stringify(actual) === JSON.stringify(expected);
    assertions.push({ name, pass, actual, expected });
    if (!pass) throw new Error(name + ': expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
  }

  await evaluate("document.getElementById('btnAdd').click()");
  await new Promise((resolve) => setTimeout(resolve, 250));
  check('records after add', await evaluate('window.__auditor.getRecords().length'), 1);
  check('record type', await evaluate('window.__auditor.getRecords()[0].type'), 'added');
  check('record source', await evaluate('window.__auditor.getRecords()[0].source'), 'demo:add');
  check('node identity present',
    typeof await evaluate('window.__auditor.getRecords()[0].node.id'), 'string');

  await evaluate("document.getElementById('btnPause').click()");
  await evaluate("document.getElementById('btnBurst').click()");
  await new Promise((resolve) => setTimeout(resolve, 250));
  check('paused buffering keeps order',
    await evaluate("window.__auditor.getRecords({onlyPaused:true}).map(r=>r.type)"),
    ['added', 'added', 'added', 'added', 'added']);
  check('paused flag', await evaluate('window.__auditor.getRecords({onlyPaused:true}).length'), 5);
  await evaluate("document.getElementById('btnResume').click()");
  await new Promise((resolve) => setTimeout(resolve, 250));
  check('final sequence preserved',
    await evaluate('window.__auditor.getRecords().length'), 6);
  check('no record remains paused',
    await evaluate('window.__auditor.getRecords().every(r=>r.paused===false)'), true);

  const beforeReplay = await evaluate('window.__auditor.getRecords().length');
  await evaluate("window.__auditor.replayType('attribute')");
  await new Promise((resolve) => setTimeout(resolve, 250));
  check('self replay never records',
    await evaluate('window.__auditor.getRecords().length'), beforeReplay);

  await evaluate("document.getElementById('btnNewRun').click()");
  await evaluate("document.getElementById('btnRetry').click()");
  await new Promise((resolve) => setTimeout(resolve, 1200));
  check('all run steps failed by Go service',
    await evaluate('window.__auditor.getRuns().slice(-1)[0].steps.every(s=>s.status==="failed")'), true);
  const attemptsBefore = await evaluate('window.__auditor.getRuns().slice(-1)[0].steps[0].attempts');
  await evaluate("document.getElementById('btnRetry').click()");
  await new Promise((resolve) => setTimeout(resolve, 600));
  check('retry does not re-execute failed steps',
    await evaluate('window.__auditor.getRuns().slice(-1)[0].steps[0].attempts'), attemptsBefore);

  const runCountBefore = await evaluate('window.__auditor.getRuns().length');
  await evaluate("document.getElementById('filterType').value='added'; document.getElementById('btnApplyFilter').click()");
  check('filter change opens separate run',
    await evaluate('window.__auditor.getRuns().length'), runCountBefore + 1);
  check('old run closed',
    await evaluate('window.__auditor.getRuns().slice(-2,-1)[0].closed'), true);

  await evaluate("document.getElementById('btnClear').click()");
  await new Promise((resolve) => setTimeout(resolve, 250));
  check('clear empties records', await evaluate('window.__auditor.getRecords().length'), 0);
  check('observer disconnected', await evaluate('window.__auditor._observer === null'), true);

  ws.close();
  console.log(JSON.stringify({ ok: true, checks: assertions.map((a) => a.name) }, null, 2));
}

function putJson(url) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method: 'PUT' }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve(JSON.parse(body)));
    });
    request.on('error', reject);
    request.end();
  });
}

putJson('http://127.0.0.1:18090/json/new?about:blank')
  .then((target) => {
    if (!target || !target.webSocketDebuggerUrl) {
      throw new Error('no page websocket url: ' + JSON.stringify(target));
    }
    return main(String(target.webSocketDebuggerUrl));
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
