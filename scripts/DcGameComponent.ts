/**
 * DcGameComponent: the client-side game script for Doublecrossery,
 * attached to the GameRoot entity. Add the game rules here.
 *
 * TEMPORARY (plan p1-t5 core load test): on start it plays one seeded 4-player AI-only
 * match with the ported core (core/ai.ts playBotGame) and logs one "[DcCore] ..." line.
 * Remove once the result is recorded.
 */
import {Component, component, ExecuteOn, NetworkingService, OnEntityStartEvent, subscribe} from 'meta/worlds';
import {playBotGame} from './core/ai';

const CORE_TEST_SEED = 12345;

@component()
export class DcGameComponent extends Component {
  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
    const t0 = Date.now();
    try {
      const r = playBotGame({seed: CORE_TEST_SEED, players: 4});
      const s = r.state;
      const winner = r.winner == null ? 'none' : s.players[r.winner].name;
      const gold = s.players.map(p => p.coins).join(',');
      console.log(
        `[DcCore] seed=${CORE_TEST_SEED} players=4 board=${s.spaces.length} steps=${r.steps} winner=${winner} reason=${r.endReason} gold=${gold} ms=${Date.now() - t0}`,
      );
    } catch (e) {
      console.log(`[DcCore] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
