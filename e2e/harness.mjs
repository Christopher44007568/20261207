// E2E harness: builds the Go binary, starts it on a free port, loads the
// locally cached Playwright/Chromium (zero npm install required), and
// provides a tiny check recorder. Used by e2e/smoke.mjs.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

export const ROOT = resolveRoot();
export const RUNTIME = join(ROOT, ".runtime");
mkdirSync(RUNTIME, { recursive: true });

function resolveRoot() {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..");
}

export async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    "/home/hj/pwtest/node_modules/playwright/index.mjs",
    "playwright",
  ].filter(Boolean);
  let lastError;
  for (const spec of candidates) {
    try {
      return await import(spec);
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`无法加载 Playwright（尝试 ${candidates.join(", ")}）：${lastError?.message}`);
}

export function resolveChrome() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM,
    "/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
    "/home/hj/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome",
    "/home/hj/.cache/ms-playwright/chromium-1169/chrome-linux/chrome",
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || undefined;
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

export function buildBinary() {
  const goBin = process.env.GO_BIN || (existsSync("/home/hj/.local/bin/go") ? "/home/hj/.local/bin/go" : "go");
  const out = join(RUNTIME, "focus-editor-e2e");
  const res = spawnSync(goBin, ["build", "-o", out, "./cmd/focus-editor"], {
    cwd: ROOT, encoding: "utf8", timeout: 120000,
    env: { ...process.env, CGO_ENABLED: "0" },
  });
  if (res.status !== 0) {
    console.error(res.stdout || "");
    console.error(res.stderr || "");
    throw new Error(`go build 失败（${goBin}）`);
  }
  return out;
}

export async function startServer(port) {
  const bin = buildBinary();
  const logFd = writeLog(join(RUNTIME, "e2e-server.log"));
  const proc = spawn(bin, ["-addr", `127.0.0.1:${port}`], {
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], env: process.env,
  });
  proc.stdout.on("data", (chunk) => logFd.write(chunk));
  proc.stderr.on("data", (chunk) => logFd.write(chunk));
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20000;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`${base}/api/health`);
      if (resp.ok) return { proc, base, stop: () => stopProcess(proc) };
    } catch (err) { lastErr = err; }
    await new Promise((r) => setTimeout(r, 200));
  }
  stopProcess(proc);
  throw new Error(`服务未就绪：${lastErr?.message || "health 超时"}`);
}

function writeLog(path) {
  return createWriteStream(path);
}

function stopProcess(proc) {
  try { process.kill(-proc.pid, "SIGTERM"); } catch { try { proc.kill("SIGTERM"); } catch {} }
  setTimeout(() => { try { proc.kill("SIGKILL"); } catch {} }, 1500);
}

export function createRecorder() {
  const checks = [];
  async function check(name, fn) {
    try {
      await fn();
      checks.push({ ok: true, message: name });
      console.log(`PASS - ${name}`);
    } catch (err) {
      checks.push({ ok: false, message: name, error: String(err?.message || err) });
      console.log(`FAIL - ${name} :: ${err?.message || err}`);
    }
  }
  return { checks, check };
}

export function writeReport(checks, extra = {}) {
  const report = {
    at: new Date().toISOString(),
    total: checks.length,
    passed: checks.filter((c) => c.ok).length,
    failed: checks.filter((c) => !c.ok).map((c) => ({ message: c.message, error: c.error })),
    checks, ...extra,
  };
  writeFileSync(join(RUNTIME, "e2e-smoke.json"), JSON.stringify(report, null, 2));
  return report;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(fn, { timeout = 15000, interval = 120, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) { last = err; }
    await sleep(interval);
  }
  throw new Error(`等待超时：${label}${last ? `（${last.message}）` : ""}`);
}
