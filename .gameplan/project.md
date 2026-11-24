# Doublecrossery

## Core Idea
summary: A single-player dungeon board game of bribes, tolls and sieges, wrapped in a roguelike run across a branching map.

The player moves around a board of dungeon cards, buys and bribes for sets, charges
tolls, defends sets with castles and ogres, and lays siege to rivals. Matches are
played against AI opponents. A roguelike run strings matches together on a branching
map with shops, power-ups and a final boss match. The game is turn-based and driven
by full-screen touch UI; there is no free-roaming character.

## Gameplay
summary: Roll, move, buy, bribe and besiege on a board of dungeon cards against AI rivals.

- **Roll and move** -- Dice move the player around a 20, 24 or 28 space board
- **Buy and bribe** -- Gold buys cards; a bribe phase decides contested ones
- **Tolls** -- Rivals landing on owned sets pay tolls
- **Defend** -- Castles and ogres strengthen a set against attack
- **Siege** -- Attack a rival's set with dice plus bonuses; ties go to the defender
- **Run** -- Choose a path across a branching map, collect power-ups, beat the boss

## Mechanics
summary: Deterministic turn-based rules in pure TypeScript modules drive the board; screens only display state.

All rules, AI opponents and roguelike logic live in pure modules under `scripts/core/`
with no engine imports and a seeded random generator, so every match can be replayed
from its seed. Screen scripts read the game state and send the player's choices back.
The third-person character, camera modes, combat and NPC systems that came with the
starting template are not used by this game.

## Game Feel
summary: Clear, readable and quick to tap through, with weight on the big moments.

Every choice is a large touch target with only legal options offered. Event popups
for sieges, double crosses and tolls wait for a tap so the player never misses what
happened. AI turns are paced to be readable without making the player wait.

## Inspiration
- Classic property-trading board games with tolls and sets
- Roguelike games with a branching map of encounters, shops and a final boss
- Tabletop dungeon games with chunky, hand-painted pieces

## Modules

- **Overview** -- Project identity, module navigation, and key tunable parameters
  includes: overview
- **Player** -- The controllable character and all movement abilities
  includes: player, movement, jump, facing, animation, state_machine, health
- **Camera** -- Third-person camera orbit, smoothing, collision avoidance, and mode switching
  includes: camera
- **Physics** -- Force controllers, ground detection, and physics simulation
  includes: physics, kinematic, dynamic, ground_detection

```yaml
overview:
  type: overview
  owns: [project_identity, module_navigation, aggregate_controls]

player:
  type: gameplay
  owns: [player_character, movement_ability, jump_ability, auto_face_rotation, animation, state_machine, character_health]
  rationale: "The controllable entity and all abilities that drive its behavior."

camera:
  type: system
  owns: [camera_orbit, camera_smoothing, camera_collision, camera_fov, camera_mode]
  rationale: "Third-person camera that follows the player with collision avoidance."

physics:
  type: system
  owns: [force_controller, ground_detection, physics_simulation, body_swapping]
  excludes: [player_character]
  rationale: "Low-level physics: force integration, ground raycasting, and body hot-swap."
```

## Tags

```yaml
responsiveness: "Properties that affect how quickly the character responds to input."
feel: "Properties that affect the overall game feel and player satisfaction."
```

## Relationships
- Player movement reads camera forward direction from the Camera module for camera-relative locomotion
- Physics module provides ground state to the Player module for jump and movement decisions
- State machine in Player module gates ability activation based on ground detection from Physics
- Player health lives on `CharacterGASComponent`; the Dead state blocks movement, jump and facing
