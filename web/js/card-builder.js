// Single source of truth for card markup, styles and event wiring. Both the
// declarative hydration path and the script mount path use these helpers,
// which guarantees identical events, style isolation and focus behavior.

import { EVENTS } from './mode-engine.js';

export function buildCard(documentRef, modeLabel) {
	const document_ = documentRef;
	const card = document_.createElement('div');
	card.className = 'card';
	card.setAttribute('data-part', 'card');

	const meta = document_.createElement('div');
	meta.className = 'card__meta';
	const badge = document_.createElement('span');
	badge.className = 'badge';
	badge.setAttribute('data-part', 'mode-badge');
	badge.textContent = modeLabel;
	const requestBadge = document_.createElement('span');
	requestBadge.className = 'badge badge--ghost';
	requestBadge.setAttribute('data-part', 'request-id');
	meta.append(badge, requestBadge);

	const title = document_.createElement('h2');
	title.className = 'card__title';
	title.setAttribute('data-part', 'title');

	const body = document_.createElement('p');
	body.className = 'card__body';
	body.setAttribute('data-part', 'body');

	const form = document_.createElement('form');
	form.className = 'card__form';
	form.setAttribute('data-part', 'form');

	const choice = buildSelect(document_);
	const draft = buildDraft(document_);
	const submit = document_.createElement('button');
	submit.type = 'submit';
	submit.className = 'button';
	submit.setAttribute('data-part', 'submit');
	submit.textContent = '提交';

	const status = document_.createElement('p');
	status.className = 'card__status';
	status.setAttribute('data-part', 'status');
	status.setAttribute('role', 'status');
	status.setAttribute('aria-live', 'polite');

	form.append(choice.field, draft.field, submit, status);
	card.append(meta, title, body, form);
	return { card, elements: { badge, requestBadge, title, body, form, choice: choice.select, draft: draft.textarea, submit, status } };
}

function buildSelect(document_) {
	const field = document_.createElement('label');
	field.className = 'field';
	const label = document_.createElement('span');
	label.className = 'field__label';
	label.textContent = '选择';
	const select = document_.createElement('select');
	select.setAttribute('data-part', 'choice');
	field.append(label, select);
	return { field, select };
}

function buildDraft(document_) {
	const field = document_.createElement('label');
	field.className = 'field';
	const label = document_.createElement('span');
	label.className = 'field__label';
	label.textContent = '草稿';
	const textarea = document_.createElement('textarea');
	textarea.rows = 3;
	textarea.setAttribute('data-part', 'draft');
	textarea.setAttribute('placeholder', '输入会在模式切换后保留');
	field.append(label, textarea);
	return { field, textarea };
}

export function fillSample(elements, payload) {
	const sample = payload.sample;
	elements.title.textContent = sample.title;
	elements.body.textContent = sample.body;
	elements.requestBadge.textContent = payload.identity?.requestId ?? '';

	elements.choice.replaceChildren();
	sample.choices.forEach((choiceText) => {
		const option = elements.choice.ownerDocument.createElement('option');
		option.value = choiceText;
		option.textContent = choiceText;
		elements.choice.append(option);
	});
}

// Delegate every interaction once per shadow root. The exact same wiring runs
// for hydrated declarative roots and script-created roots.
export function bindEvents(root, host, elements, emit) {
	elements.form.addEventListener('submit', (event) => {
		event.preventDefault();
		const detail = {
			choice: elements.choice.value,
			draft: elements.draft.value,
		};
		emit(EVENTS.SUBMIT, detail);
		elements.status.textContent = `已提交：${detail.choice} / ${detail.draft || '空草稿'}`;
	});

	[elements.choice, elements.draft].forEach((field) => {
		field.addEventListener('input', () => {
			emit(EVENTS.INPUT, {
				part: field.getAttribute('data-part'),
				value: field.value,
			});
		});
	});

	[elements.choice, elements.draft].forEach((field) => {
		field.addEventListener('focus', () => {
			host.setAttribute('data-focus', field.getAttribute('data-part'));
		});
		field.addEventListener('blur', () => {
			if (host.getAttribute('data-focus') === field.getAttribute('data-part')) {
				host.removeAttribute('data-focus');
			}
		});
	});
}
