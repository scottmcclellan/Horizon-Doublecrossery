import { GAME_DATA } from './data';
import type { Rng } from './rng';
import type { SetId, Space } from './types';

const { sets, sideDeck, sideCardCap, engine } = GAME_DATA;

/** The 52-card deck as spaces: every set's tiles, then the side cards. */
function buildDeck(): Space[] {
  const props: Space[] = [];
  for (const g of Object.keys(sets)) {
    for (let k = 0; k < sets[g].size; k++) props.push({ t: 'prop', g, k });
  }
  const side: Space[] = sideDeck.map((c) => {
    const sp: Space = { t: c.t, k: c.k };
    if (c.amt !== undefined) sp.amt = c.amt;
    if (c.dir !== undefined) sp.dir = c.dir;
    return sp;
  });
  return [...props, ...side];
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
export function dealBoard(rng: Rng, len: number): Space[] {
  const deck = buildDeck();
  const sideCards = deck.filter((x) => x.t !== 'prop');
  for (let tries = 0; tries < engine.dealTries; tries++) {
    const out: Space[] = [];
    let side = 0;
    const lead: Array<{ lead: SetId } | Space> = [
      ...Object.keys(sets).map((g) => ({ lead: g })),
      ...sideCards,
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
    if (out.length === len) return out;
  }
  return deck.slice(0, len);
}

/** Starter boards: well-connected, a few non-property spaces, none in the first spaces, plenty of sets. */
export function starterOK(lay: readonly Space[]): boolean {
  const L = lay.length;
  const gs = [...new Set(lay.filter((c) => c.g).map((c) => c.g as SetId))];
  let adj = 0;
  for (const a of gs) adj += adjacentSets(lay, a).length;
  const np = lay.filter((c) => c.t !== 'prop').length;
  return (
    adj / 2 >= Math.round(L * engine.starterAdjacencyShare) &&
    np >= engine.starterMinSideSpaces &&
    np <= Math.round(L * engine.starterMaxSideShare) &&
    !lay.slice(0, engine.starterSideFreeLead).some((c) => c.t !== 'prop') &&
    gs.length >= Math.round(L * engine.starterSetShare)
  );
}

export function dealStarter(rng: Rng, len: number): Space[] {
  let lay: Space[] = [];
  for (let i = 0; i < engine.starterTries; i++) {
    lay = dealBoard(rng, len);
    if (starterOK(lay)) return lay;
  }
  return lay;
}
