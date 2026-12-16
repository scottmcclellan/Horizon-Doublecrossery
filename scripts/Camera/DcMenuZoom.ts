/**
 * DcMenuZoom: close-up zoom for the main-menu creature camera.
 * Two-finger pinch zooms on a touch screen; in the web preview, held debug keys (= / + zoom in, - zoom out) stand in for the
 * mouse wheel, which the SDK's debug input does not expose. The zoom is a multiplier on the menu orbit distance, eased, clamped,
 * and reset whenever the menu is entered or left. DcGameComponent feeds it touches and keys and reads distanceScale().
 */
import {DebugInputService, DebugKey, DebugKeyState} from 'meta/worlds';
import type {Component, Vec2} from 'meta/worlds';

// Tuning
export const MENU_ZOOM_MIN = 0.28; // closest: 28% of the normal orbit distance (8 m -> about 2.2 m from the creature)
export const MENU_ZOOM_MAX = 1.0; // never further out than the normal menu view
const KEY_ZOOM_RATE = 1.6; // per second (log scale) while a zoom key is held
const ZOOM_EASE_K = 10; // 1/s smoothing of the shown zoom toward the target
const PINCH_MIN_PX = 1e-4; // ignore degenerate pinches (fingers on the same point)

const clamp = (v: number): number => Math.max(MENU_ZOOM_MIN, Math.min(MENU_ZOOM_MAX, v));

let target = 1;
let shown = 1;
let keyIn = false;
let keyOut = false;
const touches = new Map<number, {x: number; y: number}>();
let pinchStartDist = 0;
let pinchStartZoom = 1;

/** Binds the preview zoom keys (client only). */
export function installMenuZoomKeys(owner: Component): void {
  const svc = DebugInputService.get();
  const bind = (key: DebugKey, label: string, set: (held: boolean) => void): void => {
    svc.subscribeDebugKey(owner, key, label, p => set(p.state === DebugKeyState.Pressed));
  };
  bind(DebugKey.Equal, 'Menu zoom in', h => (keyIn = h));
  bind(DebugKey.NumpadAdd, 'Menu zoom in', h => (keyIn = h));
  bind(DebugKey.Minus, 'Menu zoom out', h => (keyOut = h));
  bind(DebugKey.NumpadSubtract, 'Menu zoom out', h => (keyOut = h));
}

function pinchDist(): number {
  const pts = [...touches.values()];
  if (pts.length < 2) return 0;
  return Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
}

export function menuZoomTouchStart(index: number, pos: Vec2): void {
  touches.set(index, {x: pos.x, y: pos.y});
  if (touches.size === 2) {
    pinchStartDist = pinchDist();
    pinchStartZoom = target;
  }
}

export function menuZoomTouchMove(index: number, pos: Vec2): void {
  if (!touches.has(index)) return;
  touches.set(index, {x: pos.x, y: pos.y});
  if (touches.size !== 2 || pinchStartDist < PINCH_MIN_PX) return;
  const d = pinchDist();
  if (d < PINCH_MIN_PX) return;
  target = clamp((pinchStartZoom * pinchStartDist) / d); // fingers apart -> closer
}

export function menuZoomTouchEnd(index: number): void {
  touches.delete(index);
  pinchStartDist = 0;
}

/** Advances held keys and the ease; returns the orbit-distance multiplier to use this frame. */
export function stepMenuZoom(dt: number): number {
  const dir = (keyOut ? 1 : 0) - (keyIn ? 1 : 0);
  if (dir !== 0) target = clamp(target * Math.exp(dir * KEY_ZOOM_RATE * dt));
  shown += (target - shown) * (1 - Math.exp(-ZOOM_EASE_K * dt));
  return shown;
}

/** Back to the normal menu view at once (menu entered or left). */
export function resetMenuZoom(): void {
  target = 1;
  shown = 1;
  touches.clear();
  pinchStartDist = 0;
}
