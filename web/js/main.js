import { ContractApiClient } from './core/api-client.js';
import { mountEventLab } from './components/event-lab.js';
import { mountSelfLoopPanel } from './components/self-loop-panel.js';
import { mountCheckpointPanel } from './components/checkpoint-panel.js';
import { $ } from './components/ui-utils.js';

const client = new ContractApiClient({ baseUrl: '' });
const eventLab = mountEventLab();

mountSelfLoopPanel({ client, bus: eventLab.bus });
mountCheckpointPanel({ client });

const serverDot = $('#serverDot');
const serverStatusText = $('#serverStatusText');

async function checkServerHealth() {
  try {
    await client.health();
    serverDot.className = 'status-dot ok';
    serverStatusText.textContent = 'Go 接口模拟器已连接 · 同源 /api';
  } catch (error) {
    serverDot.className = 'status-dot bad';
    serverStatusText.textContent = 'Go 服务未连接，请运行 npm run serve';
  }
}

checkServerHealth();
window.setInterval(checkServerHealth, 8000);
