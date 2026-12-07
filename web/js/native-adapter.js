import { STATUS } from "./definitions.js";
import { PageIdentityError, PermissionTimeoutError } from "./capability-store.js";

const PERMISSION_TIMEOUT_MS = 8000;
const ORIENTATION_EVENT_TIMEOUT_MS = 4500;

function abortError() {
  const error = new Error("Permission request was canceled");
  error.name = "AbortError";
  error.code = "aborted";
  return error;
}

function timeout(ms, promise, signal, capabilityId) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      reject(new PermissionTimeoutError(capabilityId, nativeDiagnostics(capabilityId, "timeout")));
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function nativeDiagnostics(capabilityId, branch = "unknown") {
  return [
    {
      code: branch,
      capabilityId,
      likelyCause:
        branch === "timeout"
          ? "浏览器提示未在等待预算内返回，可能被焦点、iframe 策略或用户手势限制。"
          : "能力未按预期变化。",
      nextCheck: "检查用户手势、页面身份、Permissions-Policy 与监听器回收情况。",
    },
  ];
}

function deniedResult(reason) {
  return { status: STATUS.DENIED, reason };
}

export class NativeCapabilityAdapter {
  #denied = new Set();
  #orientationSeen = false;

  async detectCapability(capabilityId) {
    if (capabilityId === "clipboard") return this.#detectClipboard();
    if (capabilityId === "notifications") return this.#detectNotifications();
    if (capabilityId === "fullscreen") return this.#detectFullscreen();
    if (capabilityId === "orientation") return this.#detectOrientation();
    throw new Error(`Unknown capability: ${capabilityId}`);
  }

  async requestCapability(capabilityId, context) {
    this.#assertContext(context);
    if (capabilityId === "clipboard") return this.#requestClipboard(context);
    if (capabilityId === "notifications") return this.#requestNotifications(context);
    if (capabilityId === "fullscreen") return this.#requestFullscreen(context);
    if (capabilityId === "orientation") return this.#requestOrientation(context);
    throw new Error(`Unknown capability: ${capabilityId}`);
  }

  async cancelCapability() {
    // Native permission prompts are controlled by the browser and cannot be
    // programmatically dismissed. Undo aborts only the page-side transaction.
  }

  observe(store, scope) {
    const listen = (target, type, handler) => {
      if (!target) return;
      target.addEventListener(type, handler, { signal: scope.signal });
      scope.track(() => target.removeEventListener(type, handler));
    };
    const observePermission = async (name, capabilityId, mapStatus = (value) => value) => {
      let status;
      try {
        status = await navigator.permissions?.query({ name });
      } catch {
        status = null;
      }
      if (scope.disposed || !status) return;
      const apply = () => {
        if (scope.disposed) return;
        const mapped = mapStatus(status.state);
        if (mapped) {
          store.setStatus(capabilityId, mapped.status, {
            reason: mapped.reason,
            source: "permission-change",
          });
        }
      };
      status.onchange = apply;
      scope.track(() => {
        status.onchange = null;
      });
      apply();
    };

    void observePermission("clipboard-read", "clipboard", permissionMap);
    void observePermission("notifications", "notifications", permissionMap);
    listen(document, "fullscreenchange", () => {
      if (document.fullscreenElement) {
        store.setStatus("fullscreen", STATUS.AVAILABLE, {
          reason: "已进入全屏",
          source: "fullscreen-change",
        });
      } else if (!this.#denied.has("fullscreen")) {
        store.setStatus("fullscreen", STATUS.PENDING, {
          reason: "已退出全屏，可再次申请",
          source: "fullscreen-change",
        });
      }
    });
    listen(window, "deviceorientation", (event) => {
      if (!hasOrientationData(event)) return;
      this.#orientationSeen = true;
      if (!this.#denied.has("orientation")) {
        store.setStatus("orientation", STATUS.AVAILABLE, {
          reason: "方向传感器事件正常",
          source: "orientation-event",
        });
      }
    });
  }

  async #detectClipboard() {
    if (!navigator.clipboard || !globalThis.isSecureContext) {
      return deniedResult("当前环境没有可用的安全剪贴板 API");
    }
    const state = await this.#queryPermission("clipboard-read");
    if (state === "granted") return { status: STATUS.AVAILABLE, reason: "剪贴板读取已授权" };
    if (state === "denied") {
      this.#denied.add("clipboard");
      return deniedResult("浏览器已拒绝剪贴板读取");
    }
    if (this.#denied.has("clipboard")) return deniedResult("剪贴板申请已被拒绝");
    return { status: STATUS.PENDING, reason: "剪贴板需要一次用户申请" };
  }

  async #detectNotifications() {
    if (typeof Notification === "undefined") {
      return deniedResult("当前浏览器不支持系统通知");
    }
    if (Notification.permission === "granted") {
      return { status: STATUS.AVAILABLE, reason: "系统通知已授权" };
    }
    if (Notification.permission === "denied") {
      this.#denied.add("notifications");
      return deniedResult("浏览器已拒绝系统通知");
    }
    if (this.#denied.has("notifications")) return deniedResult("通知申请已被拒绝");
    return { status: STATUS.PENDING, reason: "通知等待用户申请" };
  }

  #detectFullscreen() {
    if (
      !document.fullscreenEnabled &&
      typeof document.documentElement?.requestFullscreen !== "function"
    ) {
      return deniedResult("当前浏览器不支持全屏 API");
    }
    if (document.fullscreenElement) {
      return { status: STATUS.AVAILABLE, reason: "当前页面处于全屏" };
    }
    if (this.#denied.has("fullscreen")) {
      return deniedResult("本次页面会话的全屏申请已被拒绝");
    }
    return { status: STATUS.PENDING, reason: "全屏需要一次用户手势" };
  }

  #detectOrientation() {
    if (typeof DeviceOrientationEvent === "undefined") {
      return deniedResult("当前设备没有方向传感器 API");
    }
    if (this.#denied.has("orientation")) {
      return deniedResult("方向传感器申请已被拒绝");
    }
    if (this.#orientationSeen) {
      return { status: STATUS.AVAILABLE, reason: "方向传感器事件正常" };
    }
    const needsPrompt =
      typeof DeviceOrientationEvent.requestPermission === "function";
    return {
      status: STATUS.PENDING,
      reason: needsPrompt ? "需要申请方向传感器权限" : "等待首个方向传感器事件",
    };
  }

  async #requestClipboard(context) {
    this.#assertContext(context);
    try {
      const text = await navigator.clipboard.readText();
      this.#assertContext(context);
      this.#denied.delete("clipboard");
      return {
        status: STATUS.AVAILABLE,
        reason: "剪贴板读取已授权",
        payload: { sampleLength: text.length },
      };
    } catch (error) {
      if (error?.name === "NotAllowedError" || error?.name === "SecurityError") {
        this.#denied.add("clipboard");
        return deniedResult("浏览器拒绝读取剪贴板，请改用手动粘贴");
      }
      throw error;
    }
  }

  async #requestNotifications(context) {
    this.#assertContext(context);
    if (Notification.permission === "granted") {
      return { status: STATUS.AVAILABLE, reason: "系统通知已授权" };
    }
    if (Notification.permission === "denied") {
      this.#denied.add("notifications");
      return deniedResult("浏览器已拒绝系统通知");
    }
    const permission = await timeout(
      PERMISSION_TIMEOUT_MS,
      Notification.requestPermission(),
      context.signal,
      "notifications",
    );
    this.#assertContext(context);
    if (permission === "granted") {
      this.#denied.delete("notifications");
      return { status: STATUS.AVAILABLE, reason: "系统通知已授权" };
    }
    if (permission === "denied") {
      this.#denied.add("notifications");
      return deniedResult("浏览器拒绝了系统通知，请使用站内提醒");
    }
    return {
      status: STATUS.PENDING,
      timedOut: true,
      reason: "通知提示已关闭，等待确认仍可撤销",
      diagnostic: nativeDiagnostics("notifications", "prompt_dismissed"),
    };
  }

  async #requestFullscreen(context) {
    this.#assertContext(context);
    if (document.fullscreenElement) {
      return { status: STATUS.AVAILABLE, reason: "当前页面已处于全屏" };
    }
    if (typeof document.documentElement?.requestFullscreen !== "function") {
      this.#denied.add("fullscreen");
      return deniedResult("当前浏览器不支持全屏 API");
    }
    try {
      await document.documentElement.requestFullscreen({ navigationUI: "hide" });
      this.#assertContext(context);
      this.#denied.delete("fullscreen");
      return { status: STATUS.AVAILABLE, reason: "已进入全屏" };
    } catch (error) {
      if (error?.name === "AbortError") throw abortError();
      if (error?.name === "NotAllowedError" || error?.name === "SecurityError") {
        this.#denied.add("fullscreen");
        return deniedResult("浏览器未允许全屏，可改用专注模式");
      }
      throw error;
    }
  }

  async #requestOrientation(context) {
    this.#assertContext(context);
    if (typeof DeviceOrientationEvent === "undefined") {
      this.#denied.add("orientation");
      return deniedResult("当前设备不支持方向传感器");
    }
    if (typeof DeviceOrientationEvent.requestPermission === "function") {
      const permission = await timeout(
        PERMISSION_TIMEOUT_MS,
        DeviceOrientationEvent.requestPermission(),
        context.signal,
        "orientation",
      );
      this.#assertContext(context);
      if (permission !== "granted") {
        this.#denied.add("orientation");
        return deniedResult("方向传感器权限被拒绝，请使用指针视角");
      }
    }
    const event = await this.#waitForOrientation(context.signal);
    this.#assertContext(context);
    if (!event) {
      return {
        status: STATUS.PENDING,
        timedOut: true,
        reason: "已授权但未收到方向事件，申请仍可撤销",
        diagnostic: nativeDiagnostics("orientation", "orientation_event_timeout"),
      };
    }
    this.#orientationSeen = true;
    this.#denied.delete("orientation");
    return { status: STATUS.AVAILABLE, reason: "方向传感器事件正常" };
  }

  #waitForOrientation(signal) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        window.removeEventListener("deviceorientation", onEvent);
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), ORIENTATION_EVENT_TIMEOUT_MS);
      const onEvent = (event) => {
        if (hasOrientationData(event)) finish(true);
      };
      const onAbort = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        window.removeEventListener("deviceorientation", onEvent);
        reject(abortError());
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      window.addEventListener("deviceorientation", onEvent, { once: true });
    });
  }

  async #queryPermission(name) {
    try {
      const status = await navigator.permissions?.query({ name });
      return status?.state;
    } catch {
      return undefined;
    }
  }

  #assertContext(context) {
    if (!context?.isCurrent?.() || context.pageId !== context?.pageIdentity?.id) {
      throw new PageIdentityError(context?.pageId);
    }
  }
}

function permissionMap(state) {
  if (state === "granted") return { status: STATUS.AVAILABLE, reason: "能力已授权" };
  if (state === "denied") return { status: STATUS.DENIED, reason: "能力已被拒绝" };
  return { status: STATUS.PENDING, reason: "等待用户申请" };
}

function hasOrientationData(event) {
  return Boolean(
    event && (event.alpha != null || event.beta != null || event.gamma != null),
  );
}
