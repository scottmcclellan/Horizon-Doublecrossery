/**
 * DcDice3D: draws the HUD's two dice as real 3D cubes while a roll tumbles.
 * Each die is a cube with pips on all six faces (opposite faces sum to 7). Its orientation is rotated in 3D,
 * projected with a mild perspective, back faces are culled and the visible faces are shaded by a light
 * from the upper left, so the cube reads as a solid rolling object. At the end of the tumble every rotation
 * unwinds to the face-on pose that shows the rolled value, which matches the flat resting die exactly.
 */
import {Color, DrawingCommandsBuilder, Pen, SolidBrush} from 'meta/worlds';
import type {DrawingCommandData} from 'meta/worlds';

/** Surface placement in the HUD (reference px); must match the DrawingSurface in UI/DcHud.xaml. */
export const DICE3D_LEFT = 380;
export const DICE3D_TOP = 1880;
export const DICE3D_W = 300;
export const DICE3D_H = 200;
/** Die centres in surface space: the flat dice sit at x 436/532, y 1954, 84 px square. */
const CENTRES: readonly [number, number][] = [
  [436 + 42 - DICE3D_LEFT, 1954 + 42 - DICE3D_TOP],
  [532 + 42 - DICE3D_LEFT, 1954 + 42 - DICE3D_TOP],
];
/** Half edge of the cube (px). */
const H = 42;
/** Perspective focal distance (px); larger is flatter. */
const FOCAL = 360;
/** Corner rounding of each face outline (px, matches CornerRadius 14 minus the border). */
const CORNER = 11;
/** Pip offset from face centre and radius (px), as in the flat die. */
const PIP_OFF = 20;
const PIP_R = 8;
/** Quarter turns each die rolls forward over the tumble, and its sideways spin (degrees) at the start. */
const QUARTERS = [7, 6];
const SPIN_DEG = [38, -30];
const TILT_DEG = [14, -10];

type V3 = [number, number, number];
type M3 = [V3, V3, V3]; // rows

function mul(a: M3, b: M3): M3 {
  const r: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i]![j] = a[i]![0] * b[0]![j]! + a[i]![1] * b[1]![j]! + a[i]![2] * b[2]![j]!;
  return r as M3;
}
function apply(m: M3, v: V3): V3 {
  return [m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2], m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2], m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2]];
}
function rx(a: number): M3 {
  const c = Math.cos(a), s = Math.sin(a);
  return [[1, 0, 0], [0, c, -s], [0, s, c]];
}
function ry(a: number): M3 {
  const c = Math.cos(a), s = Math.sin(a);
  return [[c, 0, s], [0, 1, 0], [-s, 0, c]];
}
function rz(a: number): M3 {
  const c = Math.cos(a), s = Math.sin(a);
  return [[c, -s, 0], [s, c, 0], [0, 0, 1]];
}
function transpose(m: M3): M3 {
  return [[m[0][0], m[1][0], m[2][0]], [m[0][1], m[1][1], m[2][1]], [m[0][2], m[1][2], m[2][2]]];
}

/** Rotation that brings face v to the front (+z, toward the viewer) with its pips upright. */
const REST: readonly M3[] = [
  rx(0), // unused index 0
  rx(0), // 1 on +z
  rx(Math.PI / 2), // 2 on +y
  ry(-Math.PI / 2), // 3 on +x
  ry(Math.PI / 2), // 4 on -x
  rx(-Math.PI / 2), // 5 on -y
  rx(Math.PI), // 6 on -z
];

/** One face in die-local space: centre normal and its in-face right/up axes, so its pips match the flat die. */
interface Face {
  v: number;
  n: V3;
  u: V3;
  w: V3;
}
const FACES: Face[] = [1, 2, 3, 4, 5, 6].map((v) => {
  const inv = transpose(REST[v]!);
  return {v, n: apply(inv, [0, 0, 1]), u: apply(inv, [1, 0, 0]), w: apply(inv, [0, 1, 0])};
});

/** Pip spots (right, up in face units of PIP_OFF) for each value, the same layout as setDiePips. */
function pipSpots(v: number): [number, number][] {
  const s: [number, number][] = [];
  if (v > 1) s.push([-1, 1], [1, -1]); // a, g
  if (v > 3) s.push([1, 1], [-1, -1]); // b, f
  if (v === 6) s.push([-1, 0], [1, 0]); // c, e
  if (v % 2 === 1) s.push([0, 0]); // d
  return s;
}

/** Rounded-square outline in face units (px from face centre). */
const OUTLINE: [number, number][] = (() => {
  const pts: [number, number][] = [];
  const k = H - CORNER;
  const corners: [number, number, number][] = [[k, k, 0], [-k, k, 90], [-k, -k, 180], [k, -k, 270]];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= 3; i++) {
      const a = ((a0 + i * 30) * Math.PI) / 180;
      pts.push([cx + CORNER * Math.cos(a), cy + CORNER * Math.sin(a)]);
    }
  }
  return pts;
})();
const CIRCLE: [number, number][] = Array.from({length: 12}, (_, i) => [Math.cos((i * Math.PI) / 6), Math.sin((i * Math.PI) / 6)] as [number, number]);

const EDGE_PEN = new Pen(new SolidBrush(new Color(0.063, 0.063, 0.094, 1)), 3.5);

function fmt(n: number): string {
  return n.toFixed(1);
}

/** Light direction (toward the light) in view space: upper left and in front. */
const LIGHT: V3 = (() => {
  const l: V3 = [-0.35, 0.45, 0.82];
  const m = Math.hypot(l[0], l[1], l[2]);
  return [l[0] / m, l[1] / m, l[2] / m];
})();

function drawDie(b: DrawingCommandsBuilder, cx: number, cy: number, rot: M3): void {
  const proj = (p: V3): [number, number] => {
    const k = (FOCAL - H) / (FOCAL - p[2]);
    return [cx + p[0] * k, cy - p[1] * k];
  };
  const faces = FACES.map((f) => ({f, n: apply(rot, f.n), u: apply(rot, f.u), w: apply(rot, f.w)}));
  faces.sort((a, c) => a.n[2] - c.n[2]);
  for (const {f, n, u, w} of faces) {
    const centre: V3 = [n[0] * H, n[1] * H, n[2] * H];
    // perspective-correct facing test: the face is seen when its normal points toward the eye
    const eye: V3 = [-centre[0], -centre[1], FOCAL - H - centre[2]];
    if (n[0] * eye[0] + n[1] * eye[1] + n[2] * eye[2] <= 0.5) continue;
    const at = (x: number, y: number, lift = 0): [number, number] =>
      proj([centre[0] + u[0] * x + w[0] * y + n[0] * lift, centre[1] + u[1] * x + w[1] * y + n[1] * lift, centre[2] + u[2] * x + w[2] * y + n[2] * lift]);
    const lit = Math.max(0, n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]);
    // the face-on resting face is pure white; turned faces darken toward a cool grey
    const front = Math.max(0, n[2]);
    const shade = Math.min(1, 0.34 + 0.4 * lit + 0.3 * front * front);
    const face = new SolidBrush(new Color(shade, shade, Math.min(1, shade * 1.02 + 0.01), 1));
    let d = '';
    OUTLINE.forEach(([x, y], i) => {
      const [sx, sy] = at(x, y);
      d += `${i === 0 ? 'M' : ' L'} ${fmt(sx)},${fmt(sy)}`;
    });
    b.drawPath(face, EDGE_PEN, d + ' Z');
    const pipBrush = new SolidBrush(new Color(0.063, 0.063, 0.094, 1));
    for (const [px, py] of pipSpots(f.v)) {
      let pd = '';
      CIRCLE.forEach(([x, y], i) => {
        const [sx, sy] = at(px * PIP_OFF + x * PIP_R, py * PIP_OFF + y * PIP_R, 0.3);
        pd += `${i === 0 ? 'M' : ' L'} ${fmt(sx)},${fmt(sy)}`;
      });
      b.drawPath(pipBrush, null, pd + ' Z');
    }
  }
}

/**
 * Builds the frame of the tumble.
 * @param values the rolled values, one per die (1 or 2 dice)
 * @param roll   eased progress 0..1 of the rotation (1 = resting on the result)
 * @param lift   vertical bounce offset in px (negative is up)
 */
export function buildDice3D(values: readonly number[], roll: number, lift: number): DrawingCommandData {
  const b = new DrawingCommandsBuilder();
  const left = 1 - Math.max(0, Math.min(1, roll));
  for (let k = 0; k < values.length && k < 2; k++) {
    const v = Math.max(1, Math.min(6, Math.round(values[k]!)));
    // forward roll: the top comes toward the viewer, end over end; a sideways spin and tilt unwind with it
    const a = -left * QUARTERS[k]! * (Math.PI / 2);
    const spin = left * ((SPIN_DEG[k]! * Math.PI) / 180);
    const tilt = left * ((TILT_DEG[k]! * Math.PI) / 180);
    const rot = mul(rz(tilt), mul(ry(spin), mul(rx(a), REST[v]!)));
    const [cx, cy] = CENTRES[k]!;
    drawDie(b, cx, cy + lift, rot);
  }
  return b.build();
}
