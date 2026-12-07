import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ComponentStateStore } from "../src/component-state.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function waitForListening(child) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      reject(new Error(`server start timeout\n${stderr}`));
    }, 8000);
    const onStdout = (chunk) => {
      stdout += chunk.toString();
      const match = /LISTENING (http:\/\/[^\s]+)/.exec(stdout);
      if (match) {
        clearTimeout(timeout);
        child.stdout.off("data", onStdout);
        resolve(match[1]);
      }
    };
    child.stdout.on("data", onStdout);
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`server exited early with ${code}\n${stderr}`));
    });
  });
}

async function stopProcess(child) {
  if (child.exitCode !== null) {
    return;
  }
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 2000);
    child.once("exit", () => {
      clearTimeout(timeout);
      resolve();
    });
  });
}

async function cancelUntilActive(baseUrl, requestId) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const response = await fetch(
      `${baseUrl}/api/component-state/${requestId}/cancel`,
      { method: "POST" },
    );
    const body = await response.json();
    if (body.cancelled) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

test("组件状态序列化回归：Go 后端按版本返回且请求可独立取消", async (t) => {
  const tempDir = await mkdtemp(path.join(tmpdir(), "component-state-"));
  const binary = path.join(tempDir, "component-state-server");
  execFileSync("go", ["build", "-o", binary, "./cmd/component-state-server"], {
    cwd: root,
    stdio: "pipe",
  });

  const child = spawn(binary, [], {
    cwd: root,
    env: { ...process.env, ADDR: "127.0.0.1:0", PUBLIC_DIR: "public" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    await stopProcess(child);
    await rm(tempDir, { recursive: true, force: true });
  });
  const baseUrl = await waitForListening(child);

  const v1Response = await fetch(
    `${baseUrl}/api/component-state?version=1&requestId=v1-check`,
  );
  const v1 = await v1Response.json();
  const v2Response = await fetch(
    `${baseUrl}/api/component-state?version=2&requestId=v2-check`,
  );
  const v2 = await v2Response.json();
  assert.equal(v1.requestedVersion, 1);
  assert.equal(v1.snapshot.version, 1);
  assert.equal(v2.requestedVersion, 2);
  assert.equal(v2.snapshot.componentVersion, 2);
  assert.equal(v1.data[0].id, "item-1");
  assert.equal(v2.data[0].id, "item-1");

  const warnings = [];
  const store = new ComponentStateStore({
    componentVersion: 2,
    onWarning: (warning) => warnings.push(warning),
  });
  store.restore(v1.snapshot);
  assert.deepEqual(store.serialize().expandedItems, ["item-1"]);
  assert.deepEqual(store.serialize().selectedItems, ["item-2"]);
  assert.equal(store.serialize().legacyOptIn, true);
  assert.ok(
    warnings.some((warning) => warning.property === "savedByBuild"),
  );

  const targetUrl =
    `${baseUrl}/api/component-state?version=2&delayMs=1200` +
    "&requestId=regression-cancel";
  const keepUrl =
    `${baseUrl}/api/component-state?version=2&delayMs=350` +
    "&requestId=regression-keep";
  const targetRequest = fetch(targetUrl);
  const keepRequest = fetch(keepUrl);
  assert.equal(
    await cancelUntilActive(baseUrl, "regression-cancel"),
    true,
  );
  const [targetResponse, keepResponse] = await Promise.all([
    targetRequest,
    keepRequest,
  ]);
  await targetResponse.arrayBuffer();
  const kept = await keepResponse.json();
  assert.equal(targetResponse.status, 499);
  assert.equal(keepResponse.status, 200);
  assert.equal(kept.requestedVersion, 2);
  assert.equal(child.exitCode, null);
});
