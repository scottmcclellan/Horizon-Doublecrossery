import { GAME_DATA } from './data';
import type { Rng } from './rng';
import type { SetId, SideCardFilter, Space } from './types';

const { sets, sideDeck, sideCardCap, engine } = GAME_DATA;

/** The 52-card deck as spaces: every set's tiles, then the side cards. */
function buildDeck(sideCards: SideCardFilter = 'all'): Space[] {
  const props: Space[] = [];
  for (const g of Object.keys(sets)) {
    for (let k = 0; k < sets[g].size; k++) props.push({ t: 'prop', g, k });
  }
  const kept = sideCards === 'all' ? sideDeck : sideCards === 'none' ? [] : sideDeck.filter((c) => sideCards.includes(c.t));
  const side: Space[] = kept.map((c) => {
    const sp: Space = { t: c.t, k: c.k };
    if (c.amt !== undefined) sp.amt = c.amt;
    if (c.dir !== undefined) sp.dir = c.dir;
    return sp;
  });
  return [...props, ...side];
}

/** Side cards a deal can use under this filter (at most the cap). */
function sideCardCount(sideCards: SideCardFilter): number {
  return Math.min(sideCardCap, buildDeck(sideCards).filter((x) => x.t !== 'prop').length);
}

/** Sets touching `g`: any tile directly ahead, behind or across the board from a tile of `g`. */
export function adjacentSets(spaces: readonly Space[], g: SetId): SetId[] {
  const L = spaces.length;
  const out = new Set<SetId>();
  spaces.forEach((c, i) => {
    if (c.g !== g) return;
    for (const j of [i - 1, i + 1, L - 1 - i]) {
      if (j < 0 || j >= L || j === i) continue;
      const h = spaces[j].g;
      if (h && h !== g) out.add(h);
    }
  });
  return [...out];
}

/**
 * Mirrors the physical deal: shuffle one lead card per set with all the side cards, then deal
 * until the board is full. A set that will not fit is set aside; side cards past the cap too.
 */
export function dealBoard(rng: Rng, len: number, sideCards: SideCardFilter = 'all'): Space[] {
  return dealBoardChecked(rng, len, sideCards).spaces;
}

/** Like dealBoard, but says whether every deal try failed and the unshuffled prefix was used instead. */
export function dealBoardChecked(
  rng: Rng,
  len: number,
  sideCards: SideCardFilter = 'all',
): { spaces: Space[]; fallback: boolean } {
  const deck = buildDeck(sideCards);
  const sideDealt = deck.filter((x) => x.t !== 'prop');
  for (let tries = 0; tries < engine.dealTries; tries++) {
    const out: Space[] = [];
    let side = 0;
    const lead: Array<{ lead: SetId } | Space> = [
      ...Object.keys(sets).map((g) => ({ lead: g })),
      ...sideDealt,
    ];
    for (const c of rng.shuffled(lead)) {
      if (out.length >= len) break;
      if ('lead' in c) {
        const set = deck.filter((x) => x.g === c.lead);
        if (out.length + set.length > len) continue;
        out.push(...set.map((x) => ({ ...x })));
      } else {
        if (side >= sideCardCap) continue;
        side++;
        out.push({ ...c });
      }
    }
    if (out.length === len) return { spaces: out, fallback: false };
  }
  return { spaces: deck.slice(0, len), fallback: true };
}

/** Starter boards: well-connected, a few non-property spaces, none in the first spaces, plenty of sets. */
export function starterOK(lay: readonly Space[], sideAvailable: number = Infinity): boolean {
  const L = lay.length;
  const gs = [...new Set(lay.filter((c) => c.g).map((c) => c.g as SetId))];
  let adj = 0;
  for (const a of gs) adj += adjacentSets(lay, a).length;
  const np = lay.filter((c) => c.t !== 'prop').length;
  return (
    adj / 2 >= Math.round(L * engine.starterAdjacencyShare) &&
    np >= Math.min(engine.starterMinSideSpaces, sideAvailable) &&
    np <= Math.round(L * engine.starterMaxSideShare) &&
    !lay.slice(0, engine.starterSideFreeLead).some((c) => c.t !== 'prop') &&
    gs.length >= Math.round(L * engine.starterSetShare)
  );
}

export function dealStarter(rng: Rng, len: number, sideCards: SideCardFilter = 'all'): Space[] {
  return dealStarterChecked(rng, len, sideCards).spaces;
}

/** Like dealStarter; `fallback` is true when the last deal try itself fell back to the unshuffled prefix. */
export function dealStarterChecked(
  rng: Rng,
  len: number,
  sideCards: SideCardFilter = 'all',
): { spaces: Space[]; fallback: boolean } {
  let lay: { spaces: Space[]; fallback: boolean } = { spaces: [], fallback: false };
  for (let i = 0; i < engine.starterTries; i++) {
    lay = dealBoardChecked(rng, len, sideCards);
    if (starterOK(lay.spaces, sideCardCount(sideCards))) return lay;
  }
  return lay;
}
