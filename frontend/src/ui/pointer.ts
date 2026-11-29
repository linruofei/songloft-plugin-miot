export type PointerAxis = "x" | "y";

// Lynx 的滑块坐标有两套空间，混用会让拖动/点击在嵌套插件 frame 里整体偏移：
// - `boundingClientRect`（web-core createInvokeUIMethod）在 Web 下返回 lynx-view 局部坐标；
//   native 下 rect 含宿主 frame/状态栏偏移（见 horizontal-drag / vertical-drag 的 bounds 换算）。
// - 事件侧 Web 下 touch/click 的 `detail.x/y`、mouse 的 `event.x/y` 与 `touches[].x/y` 都是
//   lynx-view 局部坐标；而 `touches[].clientX/clientY` 和 mouse 的 `clientX/clientY` 仍是浏览器
//   视口坐标。用视口 clientX 去减局部 rect.left 会多出宿主内容区偏移（宽屏侧栏 256px 时，
//   点在 10% 处会被算成 47%）。native 只有 `detail.x/y` 与插件页面同坐标系，
//   `touches[].clientX` 仅作兜底。
export function pointerCoordinate(
  event: any,
  axis: PointerAxis,
  web: boolean,
): number {
  const clientKey = axis === "x" ? "clientX" : "clientY";
  const local = firstFinite(
    event?.detail?.[axis],
    event?.[axis],
    event?.touches?.[0]?.[axis],
    event?.changedTouches?.[0]?.[axis],
  );
  if (web && local !== undefined) return local;
  const client = firstFinite(
    event?.touches?.[0]?.[clientKey],
    event?.changedTouches?.[0]?.[clientKey],
    event?.[clientKey],
  );
  return local ?? client ?? NaN;
}

function firstFinite(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}
