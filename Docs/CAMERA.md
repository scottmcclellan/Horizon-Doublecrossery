# Doublecrossery camera

Matches the fixed overhead board view of mobile tabletop games such as Hearthstone's board: no follow, no rotation.

- Target: tabletop centre (0, 0, 0).
- Pitch: 72 degrees below horizontal (top-down with a slight tilt), camera on the +Z (near) side looking toward -Z.
- Vertical FOV: 50 degrees.
- Distance: computed at start from the screen aspect so the 10 m table plus 0.6 m margin fits the portrait width (about 26 m on a 0.46 aspect phone).
- Far clipping plane: 2000 m.
- Set in `scripts/Board/BoardCamera.ts`; re-applied when the local player spawns.
