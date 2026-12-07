export const STATUS = Object.freeze({
  AVAILABLE: "available",
  PENDING: "pending",
  DENIED: "denied",
});

export const STATUS_META = Object.freeze({
  available: { label: "可用", tone: "success" },
  pending: { label: "待申请", tone: "warning" },
  denied: { label: "已拒绝", tone: "danger" },
});

export const CAPABILITIES = Object.freeze([
  {
    id: "clipboard",
    title: "剪贴板",
    english: "Clipboard",
    accent: "coral",
    icon: "clipboard",
    description: "读取或写入剪贴板内容，让复制、粘贴和快捷收集更顺畅。",
    permissionName: "clipboard-read",
    steps: [
      { title: "点击申请", detail: "直接点击卡片按钮，保留用户手势。" },
      { title: "浏览器确认", detail: "选择允许读取剪贴板；结果只回写本项。" },
      { title: "一次试用", detail: "授权后自动验证一次读取，不重复请求。" },
    ],
    alternative: {
      action: "manual-paste",
      label: "手动粘贴",
      title: "改用粘贴输入框",
      detail: "无需权限，直接在输入框中按 Ctrl/⌘ + V。",
      button: "打开粘贴框",
    },
  },
  {
    id: "notifications",
    title: "通知",
    english: "Notifications",
    accent: "amber",
    icon: "bell",
    description: "在任务完成或需要处理时发送系统提醒，离开页面也不错过。",
    permissionName: "notifications",
    steps: [
      { title: "点击申请", detail: "由当前点击事件触发系统通知授权。" },
      { title: "选择允许", detail: "拒绝后不再次弹窗，仅保留站内替代入口。" },
      { title: "发送样例", detail: "拿到确认后发送一条可关闭的样例通知。" },
    ],
    alternative: {
      action: "in-app-reminder",
      label: "站内提醒",
      title: "改用页面内提醒",
      detail: "提醒固定出现在操作栏，不依赖浏览器系统权限。",
      button: "开启站内提醒",
    },
  },
  {
    id: "fullscreen",
    title: "全屏",
    english: "Fullscreen",
    accent: "violet",
    icon: "expand",
    description: "隐藏浏览器界面，在演示、审阅和专注工作时获得完整画布。",
    steps: [
      { title: "点击申请", detail: "必须由用户手势直接触发，不能延迟调用。" },
      { title: "进入全屏", detail: "确认后进入全屏，按 Esc 可随时退出。" },
      { title: "监听退出", detail: "仅全屏项更新，不影响其他能力。" },
    ],
    alternative: {
      action: "focus-mode",
      label: "专注模式",
      title: "改用沉浸布局",
      detail: "保留浏览器界面的灯箱布局，也能减少干扰。",
      button: "进入专注模式",
    },
  },
  {
    id: "orientation",
    title: "设备方向",
    english: "Orientation",
    accent: "teal",
    icon: "compass",
    description: "读取设备倾斜与朝向，为空间浏览和移动端手势提供输入。",
    steps: [
      { title: "点击申请", detail: "iOS 会显示系统方向传感器授权。" },
      { title: "移动设备", detail: "授权后等待首个方向事件，超时会给出候选分支。" },
      { title: "校准视角", detail: "事件到达后启用方向控制，可随时撤销申请。" },
    ],
    alternative: {
      action: "pointer-tilt",
      label: "指针控制",
      title: "改用指针视角",
      detail: "用鼠标或手指拖动画布，不读取任何传感器。",
      button: "启用指针视角",
    },
  },
]);

export const CAPABILITY_BY_ID = Object.freeze(
  Object.fromEntries(CAPABILITIES.map((capability) => [capability.id, capability])),
);

export const SIMULATION_OUTCOMES = Object.freeze([
  { value: "granted", label: "授权成功" },
  { value: "denied", label: "用户拒绝" },
  { value: "timeout", label: "等待超时" },
  { value: "error", label: "执行出错" },
  { value: "unsupported", label: "能力不支持" },
]);
