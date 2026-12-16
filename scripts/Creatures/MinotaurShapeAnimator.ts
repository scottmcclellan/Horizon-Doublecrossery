/**
 * MinotaurShapeAnimator: poses and animates the minotaur in Templates/Creatures/MinotaurShapes, built from the
 * creator's 14 model pieces, each on a named pivot at its joint. No skeleton or clips.
 * The model faces +X and its left side is -Z, so limbs swing about the side-to-side (Z) axis:
 * +Z swings a hanging part's far end forward (+X).
 *
 * Background scenery: motion is gentle but noticeable.
 * posture "stand" (default): the rest pose as built, hooves on the floor.
 * posture "sit": seated on a throne; the underside of the thighs rests at seatHeight (metres above the origin).
 * mode "idle" (default): slow breathing, the head turning slowly from side to side, and both arms and the axe
 * swaying gently, readable from the title-screen camera. No leg motion.
 * mode "walk": slow walk in place (kept but unused).
 * Game code can change either at any time: setPosture('stand' | 'sit'), setMode('idle' | 'walk'), or the properties.
 */
import {
  Component,
  component,
  ExecuteOn,
  OnEntityStartEvent,
  OnWorldUpdateEvent,
  OnWorldUpdateEventPayload,
  property,
  Quaternion,
  subscribe,
  TransformComponent,
  Vec3,
} from 'meta/worlds';
import type {Entity} from 'meta/worlds';

// Idle tuning (metres, degrees, seconds)
const BREATH_PERIOD_S = 4; // one breath
const BREATH_TORSO_RISE_M = 0.003; // torso rise at full breath
const BREATH_HEAD_RISE_M = 0.004; // head rise at full breath (world, includes the torso's)
const BREATH_HEAD_LAG_S = 0.35; // head rise follows the torso this much later
// Head looks slowly left and right (yaw), with a slight tilt into the turn
const HEAD_SWAY_PERIOD_S = 7; // one full left-right-left look
const HEAD_SWAY_DEG = 16; // yaw either side of centre
const HEAD_TILT_DEG = 3; // roll that follows the turn
const HEAD_NOD_DEG = 2; // small nod with each breath
// Arms and axe sway forward/back about the shoulder, elbow and grip
const ARM_SWAY_PERIOD_S = 5;
const AXE_ARM_SWAY_DEG = 6; // left upper arm (holds the axe)
const AXE_FOREARM_SWAY_DEG = 4; // left forearm, lagging the upper arm
const AXE_SWAY_DEG = 3; // axe rocks in the grip, lagging the forearm
const FREE_ARM_SWAY_DEG = 5; // right upper arm, opposite phase
const FREE_FOREARM_SWAY_DEG = 4;
const ARM_LAG_RAD = 0.6; // each joint trails the one above it
const SEATED_FREE_ARM_SCALE = 0.3; // right arm rests on the thigh when seated, so it barely moves
const TORSO_TILT_MAX_DEG = 2; // waist is a rigid seam: never bend the torso against the pelvis more than this

// Sit pose tuning
const PELVIS_REST_Y = 0.165; // pelvis pivot height in the built rest pose
const THIGH_UNDERSIDE_BELOW_HIP_M = 0.05; // thigh depth below the hip pivot once rotated level
// The pieces face -X in the built template (seen in preview), so forward swings are -Z here.
const SIT_THIGH_DEG = -90; // thighs forward to horizontal
const SIT_SHIN_DEG = 90; // shins hang straight down
const SIT_UPPERARM_R = new Vec3(0, 0, -20); // right upper arm forward a little
const SIT_FOREARM_R = new Vec3(0, 35, -60); // right forearm forward and inward (+Z, the right side is -Z) onto the thigh
const SIT_AXE_SLIDE_M = 0.08; // grip slides up the haft so the axe base sits near the floor
const POSTURE_BLEND_RATE = 4; // per second

// Walk tuning (unused mode)
const STRIDE_PERIOD_S = 1.2;
const THIGH_SWING_DEG = 18;
const KNEE_BEND_DEG = 25;
const ARM_SWING_DEG = 10;
const ELBOW_BEND_DEG = 8;
const BOB_M = 0.006;
const BLEND_RATE = 5;

const PIVOTS = [
  'pelvis', 'torso', 'head',
  'upperarm_L', 'forearm_L', 'axe', 'upperarm_R', 'forearm_R',
  'thigh_L', 'shin_L', 'hoof_L', 'thigh_R', 'shin_R', 'hoof_R',
];
const PIECE_COUNT = 14;

interface Part {
  tf: TransformComponent;
  pos: Vec3;
}

function clamp(v: number, lim: number): number {
  return Math.max(-lim, Math.min(lim, v));
}

function breathCurve(t: number): number {
  return 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / BREATH_PERIOD_S); // 0..1
}

@component()
export class MinotaurShapeAnimator extends Component {
  /** "idle" or "walk". */
  @property() mode: string = 'idle';
  /** "stand" or "sit". */
  @property() posture: string = 'stand';
  /** Sit: height in metres of the throne seat, where the underside of the thighs rests. */
  @property() seatHeight: number = 0.1;

  private parts: Record<string, Part> = {};
  private time = 0;
  private walkBlend = 0;
  private sitBlend = 0;
  private ready = false;
  private pieces = 0;

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    this.collect(this.entity);
    const found = Object.keys(this.parts).length;
    this.ready = found > 0;
    this.walkBlend = this.mode === 'walk' ? 1 : 0;
    this.sitBlend = this.posture === 'sit' ? 1 : 0;
    const missing = PIVOTS.filter(n => this.parts[n] === undefined);
    console.log(`[rig] MinotaurShapes pivots ${found}/${PIVOTS.length} pieces ${this.pieces}/${PIECE_COUNT} mode=${this.mode} posture=${this.posture}` +
      (missing.length ? ` missing=${missing.join(',')}` : ''));
  }

  /** Jump the idle/walk clock to `seconds`, so copies standing together move out of step. */
  setPhase(seconds: number): void {
    this.time = seconds;
  }

  /** Switch between the breathing idle and the walk in place. */
  setMode(mode: 'idle' | 'walk'): void {
    this.mode = mode;
  }

  /** Switch between standing and sitting; optionally set the seat height in metres. */
  setPosture(posture: 'stand' | 'sit', seatHeight?: number): void {
    this.posture = posture;
    if (seatHeight !== undefined) this.seatHeight = seatHeight;
  }

  private collect(e: Entity): void {
    for (const child of e.getChildren()) {
      if (PIVOTS.indexOf(child.name) >= 0 && this.parts[child.name] === undefined) {
        const tf = child.getComponent(TransformComponent);
        if (tf) this.parts[child.name] = {tf, pos: tf.localPosition};
      }
      if (child.name.startsWith('minotaur_part_') && child.parent === e && PIVOTS.indexOf(e.name) >= 0) {
        this.pieces++;
      }
      this.collect(child);
    }
  }

  @subscribe(OnWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  onUpdate(p: OnWorldUpdateEventPayload): void {
    if (!this.ready) return;
    const dt = Math.min(p.deltaTime, 0.1);
    this.time += dt;
    const t = this.time;
    this.walkBlend += ((this.mode === 'walk' ? 1 : 0) - this.walkBlend) * (1 - Math.exp(-BLEND_RATE * dt));
    this.sitBlend += ((this.posture === 'sit' ? 1 : 0) - this.sitBlend) * (1 - Math.exp(-POSTURE_BLEND_RATE * dt));
    const w = this.walkBlend;
    const st = this.sitBlend;

    // --- Idle: breathing (torso, then head slightly later) ---
    const breathT = breathCurve(t);
    const breathH = breathCurve(t - BREATH_HEAD_LAG_S);
    const torsoRise = BREATH_TORSO_RISE_M * breathT;
    const headRise = BREATH_HEAD_RISE_M * breathH - torsoRise; // local to the torso

    // --- Idle: head looks side to side, arms and axe sway (faded out while walking) ---
    const idle = 1 - w;
    const headPh = (2 * Math.PI * t) / HEAD_SWAY_PERIOD_S;
    // Eased sine that lingers a little at each side, like looking around.
    const look = Math.sin(headPh) * (1.15 - 0.15 * Math.sin(headPh) * Math.sin(headPh));
    const headYaw = HEAD_SWAY_DEG * look * idle;
    const headRoll = HEAD_TILT_DEG * Math.sin(headPh - 0.4) * idle;
    const headNod = HEAD_NOD_DEG * (breathH - 0.5) * idle;
    const armPh = (2 * Math.PI * t) / ARM_SWAY_PERIOD_S;
    const axeArm = AXE_ARM_SWAY_DEG * Math.sin(armPh) * idle;
    const axeFore = AXE_FOREARM_SWAY_DEG * Math.sin(armPh - ARM_LAG_RAD) * idle;
    const axeRock = AXE_SWAY_DEG * Math.sin(armPh - 2 * ARM_LAG_RAD) * idle;
    const freeScale = idle * (1 - (1 - SEATED_FREE_ARM_SCALE) * st);
    const freeArm = -FREE_ARM_SWAY_DEG * Math.sin(armPh + 0.5) * freeScale;
    const freeFore = -FREE_FOREARM_SWAY_DEG * Math.sin(armPh + 0.5 - ARM_LAG_RAD) * freeScale;

    // --- Walk (unused mode) ---
    const ph = (2 * Math.PI * t) / STRIDE_PERIOD_S;
    const s = Math.sin(ph);
    const c = Math.cos(ph);
    const ws = w * (1 - st); // no walking while seated
    const bob = BOB_M * ws * (Math.abs(c) - 0.5);

    // --- Body ---
    const sitLift = (this.seatHeight + THIGH_UNDERSIDE_BELOW_HIP_M - PELVIS_REST_Y) * st;
    this.setPos('pelvis', new Vec3(0, sitLift + bob, 0));
    this.setRot('pelvis', 0, 1.5 * ws * s, 0);
    this.setPos('torso', new Vec3(0, torsoRise, 0));
    this.setRot('torso', 0, clamp(-1.5 * ws * s, TORSO_TILT_MAX_DEG), clamp(1.0 * ws, TORSO_TILT_MAX_DEG));
    this.setPos('head', new Vec3(0, headRise, 0));
    this.setRot('head', headRoll, headYaw, headNod - 1.0 * ws * Math.cos(2 * ph));

    // --- Legs: seated pose, plus the walk swing ---
    const thighL = SIT_THIGH_DEG * st + THIGH_SWING_DEG * ws * s;
    const thighR = SIT_THIGH_DEG * st - THIGH_SWING_DEG * ws * s;
    const kneeL = SIT_SHIN_DEG * st - KNEE_BEND_DEG * ws * Math.max(0, c);
    const kneeR = SIT_SHIN_DEG * st - KNEE_BEND_DEG * ws * Math.max(0, -c);
    this.setRot('thigh_L', 0, 0, thighL);
    this.setRot('thigh_R', 0, 0, thighR);
    this.setRot('shin_L', 0, 0, kneeL);
    this.setRot('shin_R', 0, 0, kneeR);
    // Hooves stay level with the floor (seated, thigh + shin already cancel).
    this.setRot('hoof_L', 0, 0, -0.6 * ws * (thighL + kneeL - SIT_THIGH_DEG * st - SIT_SHIN_DEG * st));
    this.setRot('hoof_R', 0, 0, -0.6 * ws * (thighR + kneeR - SIT_THIGH_DEG * st - SIT_SHIN_DEG * st));

    // --- Arms ---
    const armSwing = ARM_SWING_DEG * ws * s;
    // Left arm holds the axe upright; the idle sway rocks arm, forearm and axe forward and back in turn.
    this.setRot('upperarm_L', 0, 0, -armSwing + axeArm);
    this.setRot('forearm_L', 0, 0, ELBOW_BEND_DEG * ws * Math.max(0, -s) + axeFore);
    this.setPos('axe', new Vec3(0, -SIT_AXE_SLIDE_M * st, 0));
    this.setRot('axe', 0, 0, axeRock);
    // Right arm rests on the right thigh when seated.
    this.setRot('upperarm_R', SIT_UPPERARM_R.x * st, SIT_UPPERARM_R.y * st, SIT_UPPERARM_R.z * st + armSwing + freeArm);
    this.setRot('forearm_R', SIT_FOREARM_R.x * st, SIT_FOREARM_R.y * st,
      SIT_FOREARM_R.z * st + ELBOW_BEND_DEG * ws * Math.max(0, s) + freeFore);
  }

  private setPos(name: string, offset: Vec3): void {
    const part = this.parts[name];
    if (part) part.tf.localPosition = part.pos.add(offset);
  }

  private setRot(name: string, x: number, y: number, z: number): void {
    const part = this.parts[name];
    if (part) part.tf.localRotation = Quaternion.fromEuler(new Vec3(x, y, z));
  }
}
