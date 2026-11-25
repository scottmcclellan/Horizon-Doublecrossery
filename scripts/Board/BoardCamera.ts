/**
 * BoardCamera: a fixed camera that looks down at the 10 x 13.5 m stone tabletop
 * from above with a slight tilt, framing the whole table in portrait.
 * Values are documented in Docs/CAMERA.md.
 */
import {
  CameraComponent,
  CameraMode,
  CameraService,
  Component,
  ExecuteOn,
  NetworkingService,
  OnEntityStartEvent,
  OnPlayerCreateEvent,
  OnPlayerCreateEventPayload,
  Quaternion,
  TransformComponent,
  Vec3,
  component,
  property,
  subscribe,
} from 'meta/worlds';

// Tuning
const TABLE_HALF_WIDTH = 5.0; // X: half of the 10 m tabletop width
const TABLE_HALF_DEPTH = 6.75; // Z: half of the 13.5 m tabletop depth
const PITCH_DEG = 85; // degrees below horizontal: nearly straight down (90 would make look-at up ambiguous)
const FOV_DEG = 22; // vertical field of view; narrow lens from far away keeps perspective slant low (setCameraMode fov is vertical)
// The scene may hold saved @property values (old 72 / 50) that override defaults. While true, the constants above win.
const USE_CODE_CAMERA_VALUES = true;

// The flat-card HUD draws the board in this rectangle of its 1080 x 2340 design (uniformly scaled, centred, top-anchored).
const REF_W = 1080;
const REF_H = 2340;
const BOARD_PX_L = 24;
const BOARD_PX_R = 1056;
const BOARD_PX_T = 564;
const BOARD_PX_B = 1934;
const DEPTH_MARGIN_PX = 40; // far/near edges may overshoot the HUD band by this much

// Geometry. The camera looks along f = (0, -sin p, -cos p) with up u = (0, cos p, -sin p),
// p = pitch below horizontal. Vertical FOV gives tan(vHalf) as the half-height of the image
// plane at depth 1; the half-width is tan(vHalf) * aspect (horizontal FOV follows from aspect).
// A table point P at camera-space depth z projects to ndc x = (P.x / z) / (tanV * aspect) and
// ndc y = ((P - cam).u / z) / tanV. Pitch foreshortens depth: a point dz further along -Z
// is only dz * sin(p) higher on screen and dz * cos(p) deeper.

/**
 * How the HUD (UI/DcHud.xaml) sits on screen. The LayoutScaler gives its child a design area of
 * max(REF_W, REF_H*aspect) x max(REF_H, REF_W/aspect) pinned top-left and scales it uniformly to the
 * screen; DcHudRoot is a fixed REF_W x REF_H grid centred horizontally and top-anchored in that area.
 * So the HUD is a uniformly scaled design: designW is its area width, offX the left margin in design px,
 * and a design px is 1/designW of the screen width (aspect*designH... = a/designW of the screen height).
 */
function hudLayout(aspect: number): {designW: number; offX: number; scale: number} {
  const designW = Math.max(REF_W, REF_H * aspect);
  return {designW, offX: (designW - REF_W) / 2, scale: 1 / designW};
}

/** Screen fractions (0..1 across width, 0..1 down height) of a HUD design-px point. */
function hudToScreen(aspect: number, px: number, py: number): number[] {
  const h = hudLayout(aspect);
  return [(h.offX + px) * h.scale, py * h.scale * aspect];
}

/** Inverse of hudToScreen: screen fractions to HUD design px. */
function screenToHud(aspect: number, sx: number, sy: number): number[] {
  const h = hudLayout(aspect);
  return [sx / h.scale - h.offX, sy / (h.scale * aspect)];
}

/** Project a world point (x, y, z) to screen fractions for a camera at `cam`. */
function projectPx(cam: number[], pitch: number, tanV: number, aspect: number, p: number[]): number[] {
  const dx = p[0] - cam[0];
  const dy = p[1] - cam[1];
  const dz = p[2] - cam[2];
  const depth = -dy * Math.sin(pitch) - dz * Math.cos(pitch); // dot with f
  const up = dy * Math.cos(pitch) - dz * Math.sin(pitch); // dot with u
  const nx = dx / depth / (tanV * aspect);
  const ny = up / depth / tanV;
  return [(nx + 1) / 2, (1 - ny) / 2];
}

/** Camera layout: look-at target Z offset and distance so the table matches the HUD board rect as drawn on screen. */
function solveFraming(pitch: number, vFovDeg: number, aspect: number): {tz: number; dist: number} {
  const tanV = Math.tan((vFovDeg * Math.PI) / 360);
  const tl = hudToScreen(aspect, BOARD_PX_L, BOARD_PX_T);
  const br = hudToScreen(aspect, BOARD_PX_R, BOARD_PX_B);
  const topLimit = hudToScreen(aspect, 0, BOARD_PX_T - DEPTH_MARGIN_PX)[1];
  const botLimit = hudToScreen(aspect, 0, BOARD_PX_B + DEPTH_MARGIN_PX)[1];
  const widthFrac = br[0] - tl[0];
  const centreNdcY = 1 - (tl[1] + br[1]); // negative: below middle
  // Depth of the table centre so the table width spans widthFrac of the screen width.
  let depthC = TABLE_HALF_WIDTH / (widthFrac * tanV * aspect);
  let tz = 0;
  let dist = 0;
  for (let i = 0; i < 80; i++) {
    // Table centre is (0,0,-tz) from the target: its up offset is tz*sin(p), depth tz*cos(p).
    tz = (centreNdcY * depthC * tanV) / Math.sin(pitch);
    dist = depthC - tz * Math.cos(pitch);
    const cam = [0, dist * Math.sin(pitch), tz + dist * Math.cos(pitch)];
    const top = projectPx(cam, pitch, tanV, aspect, [0, 0, -TABLE_HALF_DEPTH])[1];
    const bot = projectPx(cam, pitch, tanV, aspect, [0, 0, TABLE_HALF_DEPTH])[1];
    if (top >= topLimit && bot <= botLimit) break;
    depthC *= 1.02; // back off until the depth fits
  }
  return {tz, dist};
}

/** Camera for an aspect, as apply() builds it (code constants; the saved @property values are ignored here). */
function cameraFor(aspect: number): {cam: number[]; pitch: number; tanV: number} {
  const pitch = (PITCH_DEG * Math.PI) / 180;
  const tanV = Math.tan((FOV_DEG * Math.PI) / 360);
  const {tz, dist} = solveFraming(pitch, FOV_DEG, aspect);
  return {cam: [0, dist * Math.sin(pitch), tz + dist * Math.cos(pitch)], pitch, tanV};
}

/** World point on the table plane (Y = 0) that appears at HUD design pixel (hudX, hudY): inverse of the projection. */
export function hudPxToTable(aspect: number, hudX: number, hudY: number): {x: number; z: number} {
  const {cam, pitch, tanV} = cameraFor(aspect);
  const h = hudLayout(aspect);
  const sx = (h.offX + hudX) * h.scale;
  const sy = hudY * h.scale * aspect;
  const nx = 2 * sx - 1;
  const ny = 1 - 2 * sy;
  // Ray direction = f + nx * tanV * aspect * right + ny * tanV * up, right = (1, 0, 0).
  const dx = nx * tanV * aspect;
  const dy = -Math.sin(pitch) + ny * tanV * Math.cos(pitch);
  const dz = -Math.cos(pitch) - ny * tanV * Math.sin(pitch);
  const t = -cam[1] / dy;
  return {x: cam[0] + t * dx, z: cam[2] + t * dz};
}

/** HUD design px covered by 1 m of table width at the table centre. */
export function hudPxPerMeter(aspect: number): number {
  const {cam, pitch, tanV} = cameraFor(aspect);
  const a = projectPx(cam, pitch, tanV, aspect, [-0.5, 0, 0]);
  const b = projectPx(cam, pitch, tanV, aspect, [0.5, 0, 0]);
  return screenToHud(aspect, b[0], 0)[0] - screenToHud(aspect, a[0], 0)[0];
}

/** Predicted table outline in HUD design px: left/right at the near edge, top/bottom of the centreline. */
function tableRectPx(pitch: number, vFovDeg: number, aspect: number, tz: number, dist: number): number[] {
  const tanV = Math.tan((vFovDeg * Math.PI) / 360);
  const cam = [0, dist * Math.sin(pitch), tz + dist * Math.cos(pitch)];
  const c = projectPx(cam, pitch, tanV, aspect, [0, 0, 0]);
  const l = projectPx(cam, pitch, tanV, aspect, [-TABLE_HALF_WIDTH, 0, 0]);
  const r = projectPx(cam, pitch, tanV, aspect, [TABLE_HALF_WIDTH, 0, 0]);
  const t = projectPx(cam, pitch, tanV, aspect, [0, 0, -TABLE_HALF_DEPTH]);
  const b = projectPx(cam, pitch, tanV, aspect, [0, 0, TABLE_HALF_DEPTH]);
  return [
    screenToHud(aspect, l[0], 0)[0],
    screenToHud(aspect, r[0], 0)[0],
    screenToHud(aspect, 0, t[1])[1],
    screenToHud(aspect, 0, b[1])[1],
    screenToHud(aspect, 0, c[1])[1],
  ];
}

@component()
export class BoardCamera extends Component {
  @property() pitchDegrees: number = PITCH_DEG;
  @property() fieldOfView: number = FOV_DEG;

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
    this.apply();
  }

  // The engine resets the camera when the local player spawns; re-assert it.
  @subscribe(OnPlayerCreateEvent, {execution: ExecuteOn.Everywhere})
  onPlayerCreate(payload: OnPlayerCreateEventPayload): void {
    if (NetworkingService.get().isServerContext() || !payload.isLocal) return;
    this.apply();
  }

  private apply(): void {
    const cam = this.entity.getComponent(CameraComponent);
    const tx = this.entity.getComponent(TransformComponent);
    if (!cam || !tx) {
      console.warn('[BoardCamera] needs CameraComponent and TransformComponent');
      return;
    }
    const aspect = Math.max(0.3, Math.min(2.5, CameraService.get().aspectRatio || 0.46));
    const pitchDeg = USE_CODE_CAMERA_VALUES ? PITCH_DEG : this.pitchDegrees;
    const fov = USE_CODE_CAMERA_VALUES ? FOV_DEG : this.fieldOfView;
    const pitch = (pitchDeg * Math.PI) / 180;
    const {tz, dist} = solveFraming(pitch, fov, aspect);
    const target = new Vec3(0, 0, tz);
    // Camera sits on the near (+Z) side, looking toward -Z and down.
    const pos = new Vec3(0, dist * Math.sin(pitch), tz + dist * Math.cos(pitch));
    const forward = target.sub(pos).normalize();
    tx.worldPosition = pos;
    tx.worldRotation = Quaternion.lookRotation(forward, Vec3.up);
    cam.farClippingPlane = 2000;
    CameraService.get().setCameraMode(CameraMode.Custom, {
      camera: cam,
      fov,
      duration: 0,
    });
    console.log(`[BoardCamera] fixed at ${pos.toString()} dist=${dist.toFixed(2)} aspect=${aspect.toFixed(2)} targetZ=${tz.toFixed(2)}`);
    const px = tableRectPx(pitch, fov, aspect, tz, dist);
    const hud = hudLayout(aspect);
    console.log(`[BoardCamera] hud scale=${(hud.scale * 1080).toFixed(4)} (HUD width / screen width) offsetX=${hud.offX.toFixed(1)} designW=${hud.designW.toFixed(1)}`);
    console.log(`[BoardCamera] table px L=${px[0].toFixed(0)} R=${px[1].toFixed(0)} T=${px[2].toFixed(0)} B=${px[3].toFixed(0)} C=${px[4].toFixed(0)}`);
  }
}
