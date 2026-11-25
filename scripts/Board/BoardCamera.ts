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
const PITCH_DEG = 72; // degrees below horizontal: top-down with a slight tilt
const FOV_DEG = 50; // vertical field of view (CameraService.setCameraMode fov is vertical)

// The flat-card HUD draws the board in this rectangle of a 1080 x 2340 reference screen.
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

/** Project a world point (x, y, z) to reference-screen pixels for a camera at `cam`. */
function projectPx(cam: number[], pitch: number, tanV: number, aspect: number, p: number[]): number[] {
  const dx = p[0] - cam[0];
  const dy = p[1] - cam[1];
  const dz = p[2] - cam[2];
  const depth = -dy * Math.sin(pitch) - dz * Math.cos(pitch); // dot with f
  const up = dy * Math.cos(pitch) - dz * Math.sin(pitch); // dot with u
  const nx = dx / depth / (tanV * aspect);
  const ny = up / depth / tanV;
  return [((nx + 1) / 2) * REF_W, ((1 - ny) / 2) * REF_H];
}

/** Camera layout: look-at target Z offset and distance so the table matches the HUD board rect. */
function solveFraming(pitch: number, vFovDeg: number, aspect: number): {tz: number; dist: number} {
  const tanV = Math.tan((vFovDeg * Math.PI) / 360);
  const widthFrac = (BOARD_PX_R - BOARD_PX_L) / REF_W;
  const centreNdcY = 1 - (2 * ((BOARD_PX_T + BOARD_PX_B) / 2)) / REF_H; // negative: below middle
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
    if (top >= BOARD_PX_T - DEPTH_MARGIN_PX && bot <= BOARD_PX_B + DEPTH_MARGIN_PX) break;
    depthC *= 1.02; // back off until the depth fits
  }
  return {tz, dist};
}

/** Predicted table outline in reference px: left/right at the near edge, top/bottom of the centreline. */
function tableRectPx(pitch: number, vFovDeg: number, aspect: number, tz: number, dist: number): number[] {
  const tanV = Math.tan((vFovDeg * Math.PI) / 360);
  const cam = [0, dist * Math.sin(pitch), tz + dist * Math.cos(pitch)];
  const c = projectPx(cam, pitch, tanV, aspect, [0, 0, 0]);
  const l = projectPx(cam, pitch, tanV, aspect, [-TABLE_HALF_WIDTH, 0, 0]);
  const r = projectPx(cam, pitch, tanV, aspect, [TABLE_HALF_WIDTH, 0, 0]);
  const t = projectPx(cam, pitch, tanV, aspect, [0, 0, -TABLE_HALF_DEPTH]);
  const b = projectPx(cam, pitch, tanV, aspect, [0, 0, TABLE_HALF_DEPTH]);
  return [l[0], r[0], t[1], b[1], c[1]];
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
    const pitch = (this.pitchDegrees * Math.PI) / 180;
    const {tz, dist} = solveFraming(pitch, this.fieldOfView, aspect);
    const target = new Vec3(0, 0, tz);
    // Camera sits on the near (+Z) side, looking toward -Z and down.
    const pos = new Vec3(0, dist * Math.sin(pitch), tz + dist * Math.cos(pitch));
    const forward = target.sub(pos).normalize();
    tx.worldPosition = pos;
    tx.worldRotation = Quaternion.lookRotation(forward, Vec3.up);
    cam.farClippingPlane = 2000;
    CameraService.get().setCameraMode(CameraMode.Custom, {
      camera: cam,
      fov: this.fieldOfView,
      duration: 0,
    });
    console.log(`[BoardCamera] fixed at ${pos.toString()} dist=${dist.toFixed(2)} aspect=${aspect.toFixed(2)} targetZ=${tz.toFixed(2)}`);
    const px = tableRectPx(pitch, this.fieldOfView, aspect, tz, dist);
    console.log(`[BoardCamera] table px L=${px[0].toFixed(0)} R=${px[1].toFixed(0)} T=${px[2].toFixed(0)} B=${px[3].toFixed(0)} C=${px[4].toFixed(0)}`);
  }
}
