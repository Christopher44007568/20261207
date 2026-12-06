import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createTelemetry, ORIGINS, INPUT_TYPES } from '../internal/server/web/js/telemetry.js';

const snap = (telemetry, overrides = {}) => telemetry.recordSnap({
	input: INPUT_TYPES.TOUCH,
	origin: ORIGINS.GESTURE,
	fromTarget: 'ch-01',
	toTarget: 'ch-02',
	scrollLeft: 300,
	inertia: false,
	...overrides,
});

test('records gesture and programmatic events separately', () => {
	const telemetry = createTelemetry();
	snap(telemetry, { origin: ORIGINS.GESTURE, input: INPUT_TYPES.KEYBOARD });
	snap(telemetry, {
		origin: ORIGINS.PROGRAMMATIC,
		input: INPUT_TYPES.API,
		toTarget: 'ch-03',
	});
	assert.equal(telemetry.eventsByOrigin(ORIGINS.GESTURE).length, 1);
	assert.equal(telemetry.eventsByOrigin(ORIGINS.PROGRAMMATIC).length, 1);
	assert.equal(telemetry.list()[0].seq, 1);
});

test('touch inertia re-settling on the same target is counted once', () => {
	const telemetry = createTelemetry();
	assert.ok(snap(telemetry, { inertia: false }));
	const duplicate = snap(telemetry, { inertia: true, fromTarget: 'ch-02' });
	assert.equal(duplicate, null);
	assert.equal(telemetry.countByTarget('ch-02'), 1);
});

test('explicit re-entry after resetInput counts the target again', () => {
	const telemetry = createTelemetry();
	snap(telemetry);
	telemetry.resetInput(INPUT_TYPES.TOUCH);
	const again = snap(telemetry, { inertia: true, fromTarget: 'ch-02' });
	assert.ok(again);
	assert.equal(telemetry.countByTarget('ch-02'), 2);
});

test('inertia moving to a different target still records', () => {
	const telemetry = createTelemetry();
	snap(telemetry, { toTarget: 'ch-02' });
	const moved = snap(telemetry, { inertia: true, toTarget: 'ch-03' });
	assert.ok(moved);
	assert.equal(telemetry.countByTarget('ch-03'), 1);
});

test('clear empties the log and dedupe memory', () => {
	const telemetry = createTelemetry();
	snap(telemetry);
	telemetry.clear();
	assert.equal(telemetry.list().length, 0);
	assert.ok(snap(telemetry, { inertia: true }));
});
