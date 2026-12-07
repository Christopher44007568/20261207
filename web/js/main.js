import { ContentComponent, createDefaultPorts } from './content-component.js';
import { EVENTS, MODES } from './mode-engine.js';

const state = {
	component: null,
	simulateUnsupported: false,
};

function identity() {
	const stored = sessionStorage.getItem('demo-identity');
	if (stored) {
		return JSON.parse(stored);
	}
	const fresh = {
		requestId: `req-${Math.random().toString(36).slice(2, 10)}`,
		userId: 'user-demo',
		sessionId: `sess-${Math.random().toString(36).slice(2, 10)}`,
	};
	sessionStorage.setItem('demo-identity', JSON.stringify(fresh));
	return fresh;
}

function logEvent(type, detail) {
	const list = document.querySelector('[data-part="event-log"]');
	const item = document.createElement('li');
	item.textContent = `${new Date().toLocaleTimeString()} ${type} ${JSON.stringify(detail)}`;
	list.prepend(item);
	while (list.children.length > 12) {
		list.lastElementChild.remove();
	}
}

async function boot(requestedMode) {
	const mount = document.querySelector('[data-part="mount"]');
	mount.replaceChildren();
	const wrapper = document.createElement('div');
	wrapper.className = 'mount-shell';
	const slot = document.createElement('div');
	slot.className = 'mount-slot';
	const host = document.createElement('content-card');
	host.setAttribute('data-component-host', '');
	host.append(slot);
	wrapper.append(host);
	mount.append(wrapper);

	const component = new ContentComponent(host, {
		mountElement: slot,
		identity: identity(),
		simulateUnsupported: state.simulateUnsupported,
		cacheKey: 'demo',
	});
	Object.values(EVENTS).forEach((type) => {
		wrapper.addEventListener(type, (event) => logEvent(type, event.detail));
	});
	await component.start(requestedMode);
	state.component = component;
	syncStatus(component);
	return component;
}

function syncStatus(component) {
	const status = document.querySelector('[data-part="mode-status"]');
	status.textContent = `当前模式：${component.mode}${component.degraded ? '（自动降级）' : ''}`;
	const recovery = document.querySelector('[data-part="recovery-status"]');
	recovery.textContent = component.recovery
		? `声明式降级恢复：${component.recovery.skipped ? '已跳过' : '—'} → ${component.recovery.recovered ? '已恢复' : '待恢复'}`
		: '声明式降级恢复：未发生跳过';
}

async function switchMode(requestedMode) {
	if (!state.component) {
		return;
	}
	state.component = await state.component.switchMode(requestedMode);
	syncStatus(state.component);
}

async function bootDeclarativeFragment() {
	const mount = document.querySelector('[data-part="mount"]');
	mount.replaceChildren();
	const id = identity();
	const response = await fetch('/api/content/declarative', {
		headers: {
			'X-Request-Id': id.requestId,
			'X-User-Id': id.userId,
			'X-Session-Id': id.sessionId,
		},
	});
	if (!response.ok) {
		throw new Error(`declarative fragment responded ${response.status}`);
	}
	const wrapper = document.createElement('div');
	wrapper.className = 'mount-shell';
	wrapper.innerHTML = await response.text();
	mount.append(wrapper);

	const host = wrapper.querySelector('content-card');
	const component = new ContentComponent(host, {
		identity: id,
		simulateUnsupported: state.simulateUnsupported,
		cacheKey: 'demo',
	});
	Object.values(EVENTS).forEach((type) => {
		wrapper.addEventListener(type, (event) => logEvent(type, event.detail));
	});
	await component.start(MODES.DECLARATIVE);
	state.component = component;
	syncStatus(component);
}

function wireControls() {
	document.querySelector('[data-action="boot-auto"]').addEventListener('click', () => boot(MODES.AUTO));
	document.querySelector('[data-action="boot-declarative"]').addEventListener('click', () => boot(MODES.DECLARATIVE));
	document.querySelector('[data-action="boot-script"]').addEventListener('click', () => boot(MODES.SCRIPT));
	document.querySelector('[data-action="boot-fragment"]').addEventListener('click', () =>
		bootDeclarativeFragment().catch((error) => logEvent(EVENTS.ERROR, { fragment: String(error) })),
	);
	document.querySelector('[data-action="switch-declarative"]').addEventListener('click', () => switchMode(MODES.DECLARATIVE));
	document.querySelector('[data-action="switch-script"]').addEventListener('click', () => switchMode(MODES.SCRIPT));

	const toggle = document.querySelector('[data-part="force-unsupported"]');
	toggle.addEventListener('change', () => {
		state.simulateUnsupported = toggle.checked;
		logEvent('feature-toggle', { unsupportedSimulated: toggle.checked });
	});
}

wireControls();
boot(MODES.AUTO).catch((error) => logEvent(EVENTS.ERROR, { fatal: String(error) }));

// Expose for manual browser exploration.
globalThis.__demo = { state, boot, switchMode, identity, ports: createDefaultPorts() };
