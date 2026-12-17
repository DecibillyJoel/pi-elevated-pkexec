import assert from "node:assert/strict";
import { test } from "node:test";
import {
	MAX_VIEWPORT_LINES,
	MIN_VIEWPORT_LINES,
	clampOffset,
	nextOffset,
	scrollIndicator,
	viewportBudget,
	visibleWindow,
	wheelDelta,
} from "../extensions/elevated-pkexec/viewport.ts";

test("viewportBudget keeps a small terminal at the minimum", () => {
	assert.equal(viewportBudget(5), MIN_VIEWPORT_LINES);
});

test("viewportBudget caps a large terminal at the maximum", () => {
	assert.equal(viewportBudget(200), MAX_VIEWPORT_LINES);
});

test("viewportBudget subtracts the reserve", () => {
	assert.equal(viewportBudget(30, 12), 18);
});

test("viewportBudget returns the maximum for a non-finite row count", () => {
	assert.equal(viewportBudget(Number.NaN), MAX_VIEWPORT_LINES);
});

test("clampOffset pins the offset to the scrollable range", () => {
	assert.equal(clampOffset(-5, 100, 20), 0);
	assert.equal(clampOffset(500, 100, 20), 80);
	assert.equal(clampOffset(30, 100, 20), 30);
});

test("clampOffset returns zero when the content fits", () => {
	assert.equal(clampOffset(10, 5, 20), 0);
});

test("visibleWindow returns the window and the maximum offset", () => {
	const window = visibleWindow(100, 20, 0);
	assert.equal(window.start, 0);
	assert.equal(window.end, 20);
	assert.equal(window.maxOffset, 80);
});

test("visibleWindow stops the window at the end of the content", () => {
	const window = visibleWindow(100, 20, 80);
	assert.equal(window.start, 80);
	assert.equal(window.end, 100);
	assert.equal(window.maxOffset, 80);
});

test("nextOffset moves the offset by the delta and clamps it", () => {
	assert.equal(nextOffset(0, 10, 100, 20), 10);
	assert.equal(nextOffset(75, 10, 100, 20), 80);
	assert.equal(nextOffset(5, -10, 100, 20), 0);
});

test("nextOffset stays at zero when the content fits", () => {
	assert.equal(nextOffset(0, 10, 5, 20), 0);
});

test("scrollIndicator reports the visible range as one-based lines", () => {
	assert.equal(scrollIndicator(0, 20, 83), "lines 1-20 of 83");
	assert.equal(scrollIndicator(80, 100, 100), "lines 81-100 of 100");
});

test("wheelDelta returns zero for a non-wheel event", () => {
	assert.equal(wheelDelta({ type: "press" } as never), 0);
});

test("wheelDelta returns the wheel delta", () => {
	assert.equal(wheelDelta({ type: "wheel", wheelDelta: -3 } as never), -3);
});
