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
  LocalEvent,
  NetworkingService,
  OnEntityStartEvent,
  OnPlayerCreateEvent,
  OnPlayerCreateEventPayload,
  OnWorldUpdateEvent,
  Quaternion,
  TransformComponent,
  Vec3,
  component,
  property,
  serializable,
  subscribe,
} from 'meta/worlds';
import {DcBoardCamPoseEvent} from '../DcMenu';
import type {DcBoardCamPosePayload} from '../DcMenu';
import type {OnWorldUpdateEventPayload} from 'meta/worlds';

const ZOOM_DEBUG = false; // temporary: log camera applications per zoom transition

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
// Zoom tilts the camera toward straight down by ZOOM_PITCH_GAIN * (1 - 1/s) * (90 - pitch) degrees: the table is 5 degrees off the image
// plane, which is what makes a flat HUD scale differ from the true projection away from the view centre; this cancels most of it.
// 0 keeps the base pitch (about 2x the error in the self-check).
const ZOOM_PITCH_GAIN = 1;
// Full close-up (tilt 1 in DcBoardZoomPayload) uses the board intro's camera: DcGameComponent's intro sits CLOSEUP_CAM_HEIGHT_M above and
// CLOSEUP_CAM_BACK_M behind the focus tile (CAM_HEIGHT_M / CAM_BACK_M there), so a 45 degree pitch at about 22.6 m. Keep these equal to the intro's.
const CLOSEUP_CAM_HEIGHT_M = 16.002;
const CLOSEUP_CAM_BACK_M = 16.002;
// Creator: the in-game close-up sits about 5 degrees higher than the intro (looks down at 50 degrees instead of the intro's 45).
const CLOSEUP_EXTRA_PITCH_DEG = 5;
const CLOSEUP_PITCH = Math.atan2(CLOSEUP_CAM_HEIGHT_M, CLOSEUP_CAM_BACK_M) + (CLOSEUP_EXTRA_PITCH_DEG * Math.PI) / 180;
// The close-up keeps the intro's angle but sits this much further back, so the outer edges of the tiles stay in view (creator: zoom out about 20%).
const CLOSEUP_PULLBACK = 1.2;
const CLOSEUP_DIST = Math.hypot(CLOSEUP_CAM_HEIGHT_M, CLOSEUP_CAM_BACK_M) * CLOSEUP_PULLBACK;
// Landing swing (creator: after a roll, slowly zoom and pan around the landed tile like the bestiary). Only at full close-up.
const LAND_SWING_DEG = 24; // camera swings this far either side of straight-on, about the landed tile
const LAND_SWING_PERIOD_S = 16; // same slow period as the bestiary swing
const LAND_DOLLY = 0.22; // share of the close-up distance the camera drifts in by
const LAND_EASE_K = 0.9; // 1/s: how slowly the swing and dolly fade in
const LAND_DELAY_S = 6; // creator: the swing waits about 6 seconds after the landing before it starts
const LAND_SNAP_K = 14; // 1/s: how quickly the camera snaps back to its normal angle when the swing ends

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

/** Turn zoom (DcHud -> BoardCamera). The HUD board layer maps a design-px point p to scale * p + (tx, ty); the camera is
 *  re-framed so the table point that was seen at p is now seen at scale * p + (tx, ty). settled is true on the last event of a
 *  transition (the ease reached its target); it only drives a log line. */
@serializable()
export class DcBoardZoomPayload {
  @property() readonly scale: number = 1;
  @property() readonly tx: number = 0;
  @property() readonly ty: number = 0;
  @property() readonly tilt: number = 0; // 0..1: share of the intro camera angle and distance applied (eases with the zoom)
  @property() readonly settled: boolean = true;
}
export const DcBoardZoomEvent = new LocalEvent('Dc-BoardZoom', DcBoardZoomPayload);

/** DcHud -> BoardCamera: active=true once the local pawn has landed after a roll (slow swing and drift in), false when play moves on. */
@serializable()
export class DcBoardLandSwingPayload {
  @property() readonly active: boolean = false;
}
export const DcBoardLandSwingEvent = new LocalEvent('Dc-BoardLandSwing', DcBoardLandSwingPayload);
/** Landing swing strength 0..1 (eased), read by DcHud to fade the flat board overlays, which cannot follow a turned camera. */
/** wait: seconds since the landing; started: the delay has passed and the swing is playing (drives the HUD overlay fade and placard). */
export const landSwing = {amp: 0, t: 0, on: false, wait: 0, started: false};

/** Turns cam about target by the current landing swing and pulls it in by the dolly. */
function withLandSwing(cam: number[], target: number[]): number[] {
  const a = landSwing.amp;
  if (a <= 0) return cam;
  const yaw = ((LAND_SWING_DEG * Math.PI) / 180) * a * Math.sin((2 * Math.PI * landSwing.t) / LAND_SWING_PERIOD_S);
  const f = 1 - LAND_DOLLY * a;
  const ox = cam[0]! - target[0]!;
  const oy = cam[1]! - target[1]!;
  const oz = cam[2]! - target[2]!;
  const c = Math.cos(yaw);
  const sn = Math.sin(yaw);
  return [target[0]! + (ox * c + oz * sn) * f, target[1]! + oy * f, target[2]! + (-ox * sn + oz * c) * f];
}

/** Base camera for an aspect, as apply() builds it at scale 1 (code constants; the saved @property values are ignored here). */
function cameraFor(aspect: number): {cam: number[]; target: number[]; dist: number; pitch: number; tanV: number} {
  const pitch = (PITCH_DEG * Math.PI) / 180;
  const tanV = Math.tan((FOV_DEG * Math.PI) / 360);
  const {tz, dist} = solveFraming(pitch, FOV_DEG, aspect);
  return {cam: [0, dist * Math.sin(pitch), tz + dist * Math.cos(pitch)], target: [0, 0, tz], dist, pitch, tanV};
}

/** Puts the camera transform at pos looking at target (used by apply() and the intro pose). */
function placeLookAt(tx: TransformComponent, pos: Vec3, target: Vec3): void {
  const forward = target.sub(pos).normalize();
  tx.worldPosition = pos;
  tx.worldRotation = Quaternion.lookRotation(forward, Vec3.up);
}

/** Current turn zoom (see DcBoardZoomEvent), shared by apply() and gameplayCameraPose() so both always build the same camera. */
const liveZoom = {s: 1, tx: 0, ty: 0, tilt: 0};

/** The camera apply() would place right now (aspect plus the current turn zoom) as position and look-at target, for the intro's
 *  lead-in and final settle. It includes the zoom: the HUD keeps the overview zoom during play, so the identity base camera is not the real one. */
export function gameplayCameraPose(aspect: number): {pos: number[]; target: number[]} {
  const z = zoomedCameraFor(aspect, liveZoom.s, liveZoom.tx, liveZoom.ty, liveZoom.tilt);
  return {pos: z.cam, target: [z.target[0]!, 0, z.target[2]!]};
}

/** World point on the table plane (Y = 0) under HUD design px (hudX, hudY) for a camera at `cam`: inverse of the projection. */
function rayToTable(cam: number[], pitch: number, tanV: number, aspect: number, hudX: number, hudY: number): {x: number; z: number} {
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

/**
 * Camera for (aspect, s, tx, ty): the base framing with the same pitch and FOV, the look-at target moved on the table and the
 * distance divided by s. Derivation: the screen centre must show the table point q' that the base camera saw at design px
 * q = (c - t) / s (c = screen centre in design px), because the zoomed view maps q to s * q + t = c. That point becomes the
 * look-at target; it is seen from depth D0 in the base camera, so the zoomed camera sits at depth D0 / s along the view axis.
 * The pitch also tilts toward vertical by ZOOM_PITCH_GAIN * (1 - 1/s) * (90 - pitch), which shrinks the residual (the table is 5 degrees off the image plane); the residual is a few px away from the view centre.
 */
function zoomedCameraFor(aspect: number, s: number, tx: number, ty: number, tilt: number = 0): {cam: number[]; target: number[]; dist: number; pitch: number; tanV: number} {
  const base = cameraFor(aspect);
  if (s === 1 && tx === 0 && ty === 0 && tilt === 0) return base;
  const c = screenToHud(aspect, 0.5, 0.5);
  const q = rayToTable(base.cam, base.pitch, base.tanV, aspect, (c[0] - tx) / s, (c[1] - ty) / s);
  let p = base.pitch + ZOOM_PITCH_GAIN * (1 - 1 / s) * (Math.PI / 2 - base.pitch);
  const depth0 = -(0 - base.cam[1]) * Math.sin(base.pitch) - (q.z - base.cam[2]) * Math.cos(base.pitch); // depth of q from the base camera
  let dist = depth0 / s;
  if (tilt !== 0) {
    // Ease toward the intro's angle and distance; at tilt 1 the close-up is exactly the intro camera over the focus point.
    p += (CLOSEUP_PITCH - p) * tilt;
    dist += (CLOSEUP_DIST - dist) * tilt;
  }
  const cam = [q.x, dist * Math.sin(p), q.z + dist * Math.cos(p)];
  return {cam, target: [q.x, 0, q.z], dist, pitch: p, tanV: base.tanV};
}

/** World point on the table plane (Y = 0) that appears at HUD design pixel (hudX, hudY); with zoom, as seen after the zoom (scale 1, 0, 0 = the base view). */
export function hudPxToTable(aspect: number, hudX: number, hudY: number, zoom?: {scale: number; tx: number; ty: number; tilt?: number}): {x: number; z: number} {
  const {cam, pitch, tanV} = zoom === undefined ? cameraFor(aspect) : zoomedCameraFor(aspect, zoom.scale, zoom.tx, zoom.ty, zoom.tilt ?? 0);
  return rayToTable(cam, pitch, tanV, aspect, hudX, hudY);
}

/** HUD design px where the point (x, y, z) appears through the zoomed camera; y is the height above the table in metres (0 = on the table, the inverse of hudPxToTable for the same zoom). */
export function tableToHudPx(aspect: number, x: number, z: number, zoom: {scale: number; tx: number; ty: number; tilt?: number}, y: number = 0): {x: number; y: number} {
  const {cam, pitch, tanV} = zoomedCameraFor(aspect, zoom.scale, zoom.tx, zoom.ty, zoom.tilt ?? 0);
  const sp = projectPx(cam, pitch, tanV, aspect, [x, y, z]);
  const h = screenToHud(aspect, sp[0]!, sp[1]!);
  return {x: h[0]!, y: h[1]!};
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
    if (this.introActive) return;
    this.apply();
  }

  /** True while DcGameComponent's intro drives the camera (DcBoardCamPoseEvent active=true). */
  private introActive: boolean = false;

  @subscribe(DcBoardCamPoseEvent, {execution: ExecuteOn.Everywhere})
  onCamPose(p: DcBoardCamPosePayload): void {
    if (NetworkingService.get().isServerContext()) return;
    this.keepMode = !p.active && this.introActive && this.modeSet; // the intro already set the camera mode; do not re-issue it at the handover
    if (!p.active) {
      if (!this.introActive) return;
      this.introActive = false;
      this.apply();
      return;
    }
    const cam = this.entity.getComponent(CameraComponent);
    const tx = this.entity.getComponent(TransformComponent);
    if (!cam || !tx) return;
    this.introActive = true;
    placeLookAt(tx, new Vec3(p.px, p.py, p.pz), new Vec3(p.tx, p.ty, p.tz));
    if (!this.modeSet) {
      CameraService.get().setCameraMode(CameraMode.Custom, {camera: cam, fov: FOV_DEG, duration: 0});
      this.modeSet = true;
    }
  }

  /** Current turn zoom (see DcBoardZoomEvent); re-applied with the camera. */
  private modeSet: boolean = false;
  private keepMode: boolean = false;
  private zoomCalls: number = 0;

  @subscribe(DcBoardZoomEvent, {execution: ExecuteOn.Everywhere})
  onZoom(payload: DcBoardZoomPayload): void {
    if (NetworkingService.get().isServerContext()) return;
    liveZoom.s = payload.scale;
    liveZoom.tx = payload.tx;
    liveZoom.ty = payload.ty;
    liveZoom.tilt = payload.tilt;
    if (this.introActive) return; // the intro owns the camera; the stored zoom applies when it ends
    const v = this.apply(true);
    if (ZOOM_DEBUG && payload.settled) {
      console.log(`[BoardCamera] zoom applied calls=${this.zoomCalls}`);
      this.zoomCalls = 0;
    }
    if (v !== null && payload.settled) {
      console.log(`[BoardCamera] zoom s=${payload.scale.toFixed(3)} dist=${v.dist.toFixed(2)} target=(${v.target[0].toFixed(2)},${v.target[2].toFixed(2)})`);
    }
  }

  @subscribe(DcBoardLandSwingEvent, {execution: ExecuteOn.Everywhere})
  onLandSwing(p: DcBoardLandSwingPayload): void {
    if (NetworkingService.get().isServerContext()) return;
    if (p.active && !landSwing.on && landSwing.amp <= 0) landSwing.t = 0; // a fresh swing starts straight-on
    if (p.active && !landSwing.on) landSwing.wait = 0;
    landSwing.on = p.active;
    if (!p.active) landSwing.started = false;
  }

  @subscribe(OnWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  onLandSwingTick(ev: OnWorldUpdateEventPayload): void {
    if (landSwing.amp <= 0 && !landSwing.on) return;
    if (NetworkingService.get().isServerContext()) return;
    const dt = Math.min(0.1, ev.deltaTime);
    const ready = landSwing.on && liveZoom.tilt >= 0.999 && !this.introActive;
    if (ready) landSwing.wait += dt;
    else if (!landSwing.on) landSwing.wait = 0;
    const goal = ready && landSwing.wait >= LAND_DELAY_S ? 1 : 0;
    landSwing.started = goal === 1;
    landSwing.amp += (goal - landSwing.amp) * (1 - Math.exp(-(goal === 1 ? LAND_EASE_K : LAND_SNAP_K) * dt));
    if (goal === 0 && landSwing.amp < 0.003) {
      landSwing.amp = 0;
      landSwing.t = 0;
    } else {
      landSwing.t += dt;
    }
    if (!this.introActive) this.apply(true);
  }

  private apply(quiet: boolean = false): {dist: number; target: number[]} | null {
    const cam = this.entity.getComponent(CameraComponent);
    const tx = this.entity.getComponent(TransformComponent);
    if (!cam || !tx) {
      console.warn('[BoardCamera] needs CameraComponent and TransformComponent');
      return null;
    }
    const aspect = Math.max(0.3, Math.min(2.5, CameraService.get().aspectRatio || 0.46));
    const pitchDeg = USE_CODE_CAMERA_VALUES ? PITCH_DEG : this.pitchDegrees;
    const fov = USE_CODE_CAMERA_VALUES ? FOV_DEG : this.fieldOfView;
    const pitch = (pitchDeg * Math.PI) / 180;
    const {tz, dist: baseDist} = solveFraming(pitch, fov, aspect);
    // Camera sits on the near (+Z) side, looking toward -Z and down. Zoomed: closer by the scale, target moved on the table.
    // One code path for every state (identity zoom included): the camera is a pure function of (aspect, s, tx, ty).
    const z = zoomedCameraFor(aspect, liveZoom.s, liveZoom.tx, liveZoom.ty, liveZoom.tilt);
    const dist = z.dist;
    const tgt = z.target;
    const target = new Vec3(tgt[0], 0, tgt[2]);
    const sc = withLandSwing(z.cam, [tgt[0]!, 0, tgt[2]!]);
    const pos = new Vec3(sc[0]!, sc[1]!, sc[2]!);
    placeLookAt(tx, pos, target);
    cam.farClippingPlane = 2000;
    // Mode change only when it is not active yet (CameraManager does the same: mode once, then transform writes every frame).
    // Re-issuing it per zoom frame could restart a camera transition each time.
    const keep = this.keepMode;
    this.keepMode = false;
    if (!(quiet && this.modeSet) && !keep) {
      CameraService.get().setCameraMode(CameraMode.Custom, {
        camera: cam,
        fov,
        duration: 0,
      });
      this.modeSet = true;
    }
    this.zoomCalls++;
    if (quiet) return {dist, target: tgt};
    console.log(`[BoardCamera] fixed at ${pos.toString()} dist=${dist.toFixed(2)} aspect=${aspect.toFixed(2)} targetZ=${tz.toFixed(2)}`);
    const px = tableRectPx(pitch, fov, aspect, tz, baseDist);
    const hud = hudLayout(aspect);
    console.log(`[BoardCamera] hud scale=${(hud.scale * 1080).toFixed(4)} (HUD width / screen width) offsetX=${hud.offX.toFixed(1)} designW=${hud.designW.toFixed(1)}`);
    console.log(`[BoardCamera] table px L=${px[0].toFixed(0)} R=${px[1].toFixed(0)} T=${px[2].toFixed(0)} B=${px[3].toFixed(0)} C=${px[4].toFixed(0)}`);
    return {dist, target: tgt};
  }
}
