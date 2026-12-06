// Editor bootstrap: fetches versioned boundaries, renders the reader and
// connects every control to the SnapEngine.

import { SnapEngine } from './engine.js';
import { fetchBoundaries, fetchVersions, normalizeBoundaries } from './api.js';
import { loadSettings, saveSettings } from './storage.js';
import { applySnapCss, bindInputEvents, renderChapters } from './dom-adapter.js';
import { INPUT_TYPES } from './telemetry.js';

const state = {
	engine: null,
	version: 'v2',
	params: {},
	disposeInput: null,
};

async function boot() {
	const saved = loadSettings() || {};
	const form = document.getElementById('settings-form');
	prefillForm(form, saved.options || saved);

	try {
		const versions = await fetchVersions();
		state.version = saved.version || versions.default;
		renderVersionOptions(versions);
	} catch (error) {
		flashStatus(`版本接口不可用：${error.message}`, 'error');
	}

	await loadReader(saved.options || readForm(form));
	bindControls(form);
}

async function loadReader(optionsOverride) {
	const form = document.getElementById('settings-form');
	const options = optionsOverride || readForm(form);
	state.params = buildParams(options);
	state.params.version = state.version;

	const payload = await fetchBoundaries(state.params);
	const normalized = normalizeBoundaries(payload);
	const container = document.getElementById('reader');
	const chapters = renderChapters(container, normalized.chapters);

	state.engine = new SnapEngine({ container, chapters, options });
	applySnapCss(container, options, true);
	state.disposeInput = bindInputEvents(container, state.engine, {
		ResizeObserverRef: window.ResizeObserver,
	});

	const start = Math.min(options.startChapter, chapters.length - 1);
	if (start > 0 && chapters[start]) {
		state.engine.scrollToTarget(state.engine.targets[start], {
			input: INPUT_TYPES.INIT,
		});
	}

	wireEngineEvents(state.engine);
	renderChapterControls(chapters);
	updateTelemetryPanel();
	flashStatus(`已加载 ${normalized.version} (${normalized.schema})，共 ${chapters.length} 章`);
}

function wireEngineEvents(engine) {
	engine.on('markers', ({ current, next }) => {
		document.getElementById('current-target').textContent = current
			? labelFor(current) : '—';
		document.getElementById('next-target').textContent = next
			? labelFor(next) : '—';
	});
	engine.on('settle', ({ status }) => {
		const element = document.getElementById('snap-status');
		element.textContent = statusLabel(status);
		element.dataset.status = status;
	});
	engine.on('snap', () => updateTelemetryPanel());
	engine.on('snap-deduped', () => updateTelemetryPanel(true));
	engine.on('recompute', ({ reason, revision }) => {
		document.getElementById('revision').textContent = String(revision);
		flashStatus(`已按实际元素边界重算吸附点（${reason}）`);
	});
	engine.on('undo', () => {
		renderChapterControls(engine.chapters);
		updateTelemetryPanel();
		document.getElementById('undo-btn').disabled = !engine.history.canUndo();
	});
}

function bindControls(form) {
	form.addEventListener('submit', (event) => {
		event.preventDefault();
		const options = readForm(form);
		saveSettings({ version: state.version, options });
		state.engine.updateOptions(options);
		applySnapCss(document.getElementById('reader'), options, state.engine.snapEnabled);
	});

	document.getElementById('version-select').addEventListener('change', async (event) => {
		state.version = event.target.value;
		teardownReader();
		await loadReader(readForm(form));
	});

	document.getElementById('toggle-snap').addEventListener('click', (event) => {
		const engine = state.engine;
		if (engine.snapEnabled) {
			engine.disableSnap();
			event.target.textContent = '重新启用捕捉';
		} else {
			engine.enableSnap();
			event.target.textContent = '临时关闭捕捉';
		}
		applySnapCss(document.getElementById('reader'), engine.options, engine.snapEnabled);
		document.getElementById('undo-btn').disabled = !engine.history.canUndo();
	});

	document.getElementById('undo-btn').addEventListener('click', () => {
		state.engine.undo();
		applySnapCss(document.getElementById('reader'), state.engine.options, state.engine.snapEnabled);
	});

	document.getElementById('reload-btn').addEventListener('click', () => loadReader(readForm(form)));
}

function teardownReader() {
	if (state.disposeInput) state.disposeInput();
	if (state.engine) state.engine.destroy();
	document.getElementById('reader').innerHTML = '';
}

function renderChapterControls(chapters) {
	const list = document.getElementById('chapter-list');
	list.innerHTML = '';
	chapters.forEach((chapter, position) => {
		const row = document.createElement('div');
		row.className = 'chapter-row';
		row.dataset.id = chapter.id;
		row.innerHTML = `
			<span class="chapter-name">${chapter.title || chapter.id}</span>
			<button type="button" data-action="left" ${position === 0 ? 'disabled' : ''}>←</button>
			<button type="button" data-action="right" ${position === chapters.length - 1 ? 'disabled' : ''}>→</button>
			<button type="button" data-action="delete">删除</button>
		`;
		row.querySelector('[data-action="delete"]').addEventListener('click', () => {
			if (state.engine.deleteChapter(chapter.id)) renderChapterControls(state.engine.chapters);
		});
		row.querySelector('[data-action="left"]').addEventListener('click', () => moveChapter(position, -1));
		row.querySelector('[data-action="right"]').addEventListener('click', () => moveChapter(position, 1));
		list.appendChild(row);
	});
}

function moveChapter(position, direction) {
	const ids = state.engine.chapters.map((chapter) => chapter.id);
	const target = position + direction;
	if (target < 0 || target >= ids.length) return;
	[ids[position], ids[target]] = [ids[target], ids[position]];
	state.engine.reorderChapters(ids);
	renderChapterControls(state.engine.chapters);
}

function updateTelemetryPanel(deduped = false) {
	const engine = state.engine;
	if (!engine) return;
	const events = engine.telemetry.list();
	document.getElementById('telemetry-count').textContent = String(events.length);
	document.getElementById('gesture-count').textContent =
		String(events.filter((event) => event.origin === 'gesture').length);
	document.getElementById('programmatic-count').textContent =
		String(events.filter((event) => event.origin === 'programmatic').length);
	const body = document.getElementById('telemetry-body');
	body.innerHTML = events.slice(-8).reverse().map((event) => `
		<tr>
			<td>${event.seq}</td><td>${event.origin}</td><td>${event.input}</td>
			<td>${event.toTarget ?? '—'}</td><td>${event.inertia ? '是' : '否'}</td>
		</tr>
`).join('');
	if (deduped) flashStatus('惯性滚动重复吸附已去重，未重复计数');
	document.getElementById('undo-btn').disabled = !engine.history.canUndo();
}

// ---- small form helpers -------------------------------------------------

function readForm(form) {
	const data = new FormData(form);
	return {
		align: data.get('align'),
		scrollPadding: Number(data.get('scrollPadding')),
		scrollMargin: Number(data.get('scrollMargin')),
		keyboardStep: Number(data.get('keyboardStep')),
		startChapter: Number(data.get('startChapter')),
	};
}

function prefillForm(form, options) {
	if (!options) return;
	for (const [key, value] of Object.entries(options)) {
		const field = form.elements[key];
		if (field) field.value = value;
	}
}

function buildParams(options) {
	return {
		count: 12,
		scrollPadding: options.scrollPadding,
		scrollMargin: options.scrollMargin,
	};
}

function renderVersionOptions(versions) {
	const select = document.getElementById('version-select');
	select.innerHTML = versions.versions
		.map((version) => `<option value="${version}">${version} — ${versions.schemas[version]}</option>`)
		.join('');
	select.value = state.version;
}

function labelFor(target) {
	return `${target.id} (#${target.index + 1}) @${target.x}px`;
}

function statusLabel(status) {
	const labels = {
		'on-snap': '已吸附',
		free: '自由停靠（正常，非失败）',
		disabled: '捕捉已临时关闭',
		empty: '无章节',
	};
	return labels[status] || status;
}

function flashStatus(message, level = 'info') {
	const element = document.getElementById('status-line');
	element.textContent = message;
	element.dataset.level = level;
}

if (document.readyState === 'loading') {
	document.addEventListener('DOMContentLoaded', boot);
} else {
	boot();
}
