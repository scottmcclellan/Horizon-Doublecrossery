// Minimal stand-in for the Horizon SDK module 'meta/worlds', used only by tests/soundMap.test.mjs (mapped in by a resolve hook).
// Every one-shot sound that DcFeedback plays is recorded in globalThis.__dcPlayed as {path, vol, spatial}.
export const AudioEmitterType = { Spatial: 'spatial', NonSpatial: 'nonspatial' };
export const HapticLocation = { BothHands: 'both' };
export class SoundAsset {
  constructor(path) { this.path = path; }
}
export const AudioService = {
  get() {
    return {
      playOneShotAsset(o) {
        (globalThis.__dcPlayed ??= []).push({ path: o.soundAsset.path, vol: o.playVolume, spatial: o.emitterType === 'spatial' });
      },
    };
  },
};
export const HapticsService = {
  get() {
    return { playOneShot(loc, clip) { (globalThis.__dcHaptics ??= []).push(clip); } };
  },
};
