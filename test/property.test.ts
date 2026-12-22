import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import {
	MAX_VIEWPORT_LINES,
	MIN_VIEWPORT_LINES,
	clampOffset,
	nextOffset,
	viewportBudget,
	visibleWindow,
} from "../extensions/elevated-pkexec/viewport.ts";

test("clampOffset stays in the scrollable range", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: -1000, max: 1000 }),
			fc.integer({ min: 0, max: 200 }),
			fc.integer({ min: 1, max: 25 }),
			(offset, total, viewport) => {
				const max = Math.max(0, total - Math.max(1, viewport));
				const clamped = clampOffset(offset, total, viewport);
				assert.ok(clamped >= 0 && clamped <= max);
			},
		),
	);
});

test("nextOffset equals the clamped sum of current and delta", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 0, max: 100 }),
			fc.integer({ min: -50, max: 50 }),
			fc.integer({ min: 0, max: 150 }),
			fc.integer({ min: 1, max: 20 }),
			(current, delta, total, viewport) => {
				assert.equal(nextOffset(current, delta, total, viewport), clampOffset(current + delta, total, viewport));
			},
		),
	);
});

test("visibleWindow stays inside the total line count", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 0, max: 200 }),
			fc.integer({ min: 1, max: 25 }),
			fc.integer({ min: -50, max: 200 }),
			(total, viewport, offset) => {
				const window = visibleWindow(total, viewport, offset);
				assert.ok(window.start >= 0 && window.start <= total);
				assert.ok(window.end >= window.start && window.end <= total);
				assert.equal(window.maxOffset, Math.max(0, total - viewport));
			},
		),
	);
});

test("viewportBudget stays within the configured limits", () => {
	fc.assert(
		fc.property(fc.integer({ min: -100, max: 200 }), (rows) => {
			const budget = viewportBudget(rows);
			assert.ok(budget >= MIN_VIEWPORT_LINES && budget <= MAX_VIEWPORT_LINES);
		}),
	);
});
