window.RM = window.RM || {};

RM.bootstrap = async function bootstrap() {
  RM.initActions();
  RM.renderChrome();
  try {
    await RM.refreshState();
  } catch (error) {
    const statusNode = document.getElementById("serverStatus");
    if (statusNode) {
      statusNode.classList.remove("online");
      statusNode.classList.add("offline");
      statusNode.textContent = "服务离线";
    }
    RM.toast(`无法加载阅读标记状态：${error.message}`, "error");
    RM.renderDocument();
  }
};

RM.bootstrap();
