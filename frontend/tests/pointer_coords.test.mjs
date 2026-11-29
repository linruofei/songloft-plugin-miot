// Lynx 上报的滑块坐标必须与 boundingClientRect 同处 lynx-view 局部坐标系。
// Web 事件同时带视口坐标（touches[].clientX / mouse clientX）和本地坐标
// （detail.x / event.x / touches[].x），混用会把宿主内容区偏移算进点击比例。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

function load(file) {
  const source = readFileSync(new URL(file, import.meta.url), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
  const exports = {};
  new Function("require", "exports", js)((name) => {
    throw new Error(name);
  }, exports);
  return exports;
}

const { pointerCoordinate } = load("../src/ui/pointer.ts");
const { horizontalSliderBounds, horizontalSliderValue } = load(
  "../src/ui/horizontal-drag.ts",
);
const { volumeFromY } = load("../src/ui/vertical-drag.ts");

const webTouch = (local) => ({
  detail: { x: local, y: local },
  touches: [{ clientX: local + 256, clientY: local + 64, x: local, y: local }],
});

test("web touch uses the lynx-view local x, not the viewport clientX", () => {
  assert.equal(pointerCoordinate(webTouch(40), "x", true), 40);
  assert.equal(pointerCoordinate(webTouch(40), "y", true), 40);
});

test("web mouse uses event.x/y and click uses detail", () => {
  assert.equal(
    pointerCoordinate({ x: 52, y: 9, clientX: 308, clientY: 73 }, "x", true),
    52,
  );
  assert.equal(
    pointerCoordinate({ detail: { x: 71, y: 11 }, clientX: 327 }, "x", true),
    71,
  );
});

test("web events without local coordinates still fall back to clientX", () => {
  assert.equal(pointerCoordinate({ clientX: 120 }, "x", true), 120);
  assert.equal(
    pointerCoordinate(
      { changedTouches: [{ clientX: 88 }], touches: [] },
      "x",
      true,
    ),
    88,
  );
});

test("native uses detail.x/y and falls back to the touch client coordinate", () => {
  assert.equal(
    pointerCoordinate(
      { detail: { x: 77, y: 12 }, touches: [{ clientX: 333, clientY: 44 }] },
      "x",
      false,
    ),
    77,
  );
  assert.equal(
    pointerCoordinate({ touches: [{ clientX: 88, clientY: 21 }] }, "y", false),
    21,
  );
});

test("non-finite candidates are skipped", () => {
  assert.equal(
    pointerCoordinate({ detail: { x: NaN }, touches: [{ x: 9 }] }, "x", true),
    9,
  );
  assert.ok(Number.isNaN(pointerCoordinate({}, "x", true)));
});

test("web offset layout maps a click to the same fraction it visually hits", () => {
  // 宽屏布局：插件 lynx-view 内缩 256px，轨道相对插件页面 left=16、宽 600。
  const track = { left: 16, width: 600 };
  const root = { left: 256 };
  const bounds = horizontalSliderBounds(track, root, true);
  assert.deepEqual(bounds, { left: 16, width: 600 });
  const atTenPercent = track.left + track.width * 0.1;
  const event = {
    detail: { x: atTenPercent },
    touches: [{ clientX: atTenPercent + 256, x: atTenPercent }],
  };
  const value = horizontalSliderValue(
    pointerCoordinate(event, "x", true),
    bounds.left,
    bounds.width,
    0,
    200,
  );
  assert.equal(Math.round(value), 20);
  // 旧实现用视口 clientX 减局部 rect.left：同样点 10% 会被放大到约 52.7%。
  const legacy = horizontalSliderValue(
    event.touches[0].clientX,
    bounds.left,
    bounds.width,
    0,
    200,
  );
  assert.equal(Math.round(legacy), 105);
});

test("web vertical volume uses the local y against its local rect", () => {
  const bounds = { top: 8, height: 148 };
  const local = bounds.top + 37;
  const event = {
    detail: { y: local },
    touches: [{ clientY: local + 64, y: local }],
  };
  // 轨道顶部约 25% 处：音量约 75%。
  assert.equal(
    volumeFromY(
      pointerCoordinate(event, "y", true),
      bounds.top,
      bounds.height,
    ),
    75,
  );
});
