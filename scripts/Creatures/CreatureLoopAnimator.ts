/**
 * CreatureLoopAnimator: data-driven version of KoboldShapeAnimator. Put it on a creature's root entity, set
 * `creature` to a key of CREATURE_LOOPS (data/creatureLoops.ts) and it plays that creature's baked loop on the child
 * pivot entities, found by exact name. A new creature needs only a data file and one table entry, no new component.
 * Axes, quaternion layout and table format are the same as KoboldShapeAnimator (Horizon frame, Y up, right handed,
 * rotations local to the parent pivot, rest = identity). frameFix (default 'none'): if limbs swing the wrong way
 * in Studio, try 'yaw180', then 'mirrorX'. speed scales playback.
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
import {CREATURE_LOOPS} from './data/creatureLoops';
import type {CreatureLoop} from './data/creatureLoopTypes';

const MAX_STEP_S = 0.1; // longest frame step the playback follows

interface Part {
  tf: TransformComponent;
  pos: Vec3;
}

@component()
export class CreatureLoopAnimator extends Component {
  /** Key of CREATURE_LOOPS, for example "spider". */
  @property() creature: string = 'spider';
  /** Playback speed multiplier. */
  @property() speed: number = 1;
  /** Rotation frame correction: "none", "yaw180" or "mirrorX". */
  @property() frameFix: string = 'none';

  private loop: CreatureLoop | undefined = undefined;
  private parts: Record<string, Part> = {};
  private time = 0;
  private ready = false;

  /** Jump the loop clock to `seconds`, so copies standing together move out of step. */
  setPhase(seconds: number): void {
    this.time = seconds;
  }

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    const loop = CREATURE_LOOPS[this.creature];
    if (loop === undefined) {
      console.log(`[CreatureLoop] unknown creature '${this.creature}'`);
      return;
    }
    this.loop = loop;
    this.collect(this.entity);
    const found = Object.keys(this.parts).length;
    const missing = loop.pivots.filter(n => this.parts[n] === undefined);
    console.log(`[CreatureLoop] ${this.creature} pivots ${found}/${loop.pivots.length}` +
      (missing.length ? ` missing=${missing.join(',')}` : ''));
    this.ready = found > 0;
    // Pivots that the loop never moves hold the rest pose.
    for (let i = 0; i < loop.pivots.length; i++) {
      if (loop.rot[i].length === 0) this.setRot(loop.pivots[i], 0, 0, 0, 1);
    }
  }

  private collect(e: Entity): void {
    const loop = this.loop;
    if (!loop) return;
    for (const child of e.getChildren()) {
      if (loop.pivots.indexOf(child.name) >= 0 && this.parts[child.name] === undefined) {
        const tf = child.getComponent(TransformComponent);
        if (tf) this.parts[child.name] = {tf, pos: tf.localPosition};
      }
      this.collect(child);
    }
  }

  @subscribe(OnWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  onUpdate(p: OnWorldUpdateEventPayload): void {
    const loop = this.loop;
    if (!this.ready || !loop) return;
    this.time += Math.min(p.deltaTime, MAX_STEP_S) * this.speed;
    this.time %= loop.seconds;
    if (this.time < 0) this.time += loop.seconds;
    const t = this.time;
    const times = loop.times;
    let k = 0;
    while (k < times.length - 2 && t >= times[k + 1]) k++;
    const f = Math.max(0, Math.min(1, (t - times[k]) / (times[k + 1] - times[k])));

    for (let i = 0; i < loop.pivots.length; i++) {
      const a = loop.rot[i];
      if (a.length === 0) continue;
      this.sampleRot(loop.pivots[i], a, k, f);
    }
    for (let i = 0; i < loop.posPivots.length; i++) {
      const part = this.parts[loop.posPivots[i]];
      if (!part) continue;
      const a = loop.pos[i];
      const o0 = a.length === 3 ? 0 : 3 * k;
      const o1 = a.length === 3 ? 0 : 3 * (k + 1);
      let px = a[o0] + (a[o1] - a[o0]) * f;
      const py = a[o0 + 1] + (a[o1 + 1] - a[o0 + 1]) * f;
      let pz = a[o0 + 2] + (a[o1 + 2] - a[o0 + 2]) * f;
      if (this.frameFix === 'yaw180') {
        px = -px;
        pz = -pz;
      } else if (this.frameFix === 'mirrorX') {
        px = -px;
      }
      part.tf.localPosition = part.pos.add(new Vec3(px, py, pz));
    }
  }

  /** Normalized lerp between keys k and k+1 of a flat quaternion track, flipping to the shortest path. */
  private sampleRot(name: string, a: number[], k: number, f: number): void {
    const o0 = a.length === 4 ? 0 : 4 * k;
    const o1 = a.length === 4 ? 0 : 4 * (k + 1);
    const dot = a[o0] * a[o1] + a[o0 + 1] * a[o1 + 1] + a[o0 + 2] * a[o1 + 2] + a[o0 + 3] * a[o1 + 3];
    const s = dot < 0 ? -1 : 1;
    const x = a[o0] + (s * a[o1] - a[o0]) * f;
    const y = a[o0 + 1] + (s * a[o1 + 1] - a[o0 + 1]) * f;
    const z = a[o0 + 2] + (s * a[o1 + 2] - a[o0 + 2]) * f;
    const w = a[o0 + 3] + (s * a[o1 + 3] - a[o0 + 3]) * f;
    const len = Math.sqrt(x * x + y * y + z * z + w * w) || 1;
    this.setRot(name, x / len, y / len, z / len, w / len);
  }

  private setRot(name: string, x: number, y: number, z: number, w: number): void {
    const part = this.parts[name];
    if (!part) return;
    if (this.frameFix === 'yaw180') part.tf.localRotation = new Quaternion(-x, y, -z, w);
    else if (this.frameFix === 'mirrorX') part.tf.localRotation = new Quaternion(x, -y, -z, w);
    else part.tf.localRotation = new Quaternion(x, y, z, w);
  }
}
