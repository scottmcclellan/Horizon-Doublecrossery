/**
 * BoardCamera: a fixed camera that looks down at the 10 x 10 m stone tabletop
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
const TABLE_HALF_SIZE = 5.0; // half of the 10 m tabletop
const FRAME_MARGIN = 0.6; // metres of dungeon visible beyond each table edge
const PITCH_DEG = 72; // degrees below horizontal: top-down with a slight tilt
const FOV_DEG = 50; // vertical field of view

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
    const vHalf = (this.fieldOfView * Math.PI) / 360;
    const hHalf = Math.atan(Math.tan(vHalf) * aspect);
    const half = TABLE_HALF_SIZE + FRAME_MARGIN;
    // Fit the table width horizontally, and its depth vertically, take the farther.
    const distW = half / Math.tan(hHalf);
    const distH = (half * Math.sin((this.pitchDegrees * Math.PI) / 180) + 1.0) / Math.tan(vHalf);
    const dist = Math.max(distW, distH);
    const pitch = (this.pitchDegrees * Math.PI) / 180;
    const target = new Vec3(0, 0, 0);
    // Camera sits on the near (+Z) side, looking toward -Z and down.
    const pos = new Vec3(0, dist * Math.sin(pitch), dist * Math.cos(pitch));
    const forward = target.sub(pos).normalize();
    tx.worldPosition = pos;
    tx.worldRotation = Quaternion.lookRotation(forward, Vec3.up);
    cam.farClippingPlane = 2000;
    CameraService.get().setCameraMode(CameraMode.Custom, {
      camera: cam,
      fov: this.fieldOfView,
      duration: 0,
    });
    console.log(`[BoardCamera] fixed at ${pos.toString()} dist=${dist.toFixed(2)} aspect=${aspect.toFixed(2)}`);
  }
}
