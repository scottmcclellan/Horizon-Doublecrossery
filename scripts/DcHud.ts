/**
 * DcHud: client-side match HUD script, attached to the DcHud entity (ScreenSpace CustomUi panel
 * showing UI/DcHud.xaml). Plan p2-t3/p2-t4 (screen part): creates a 4-seat match and plays it AI-only on
 * screen, one action every STEP_SECONDS. All rules live in ./core; this file only calls matchController
 * and matchView (plus chooseIntent to drive the human seat as an AI, the same way the controller's stepAi does).
 * The view model is FLAT (no collections): s0..s19 = board spaces, p0..p3 = seat panels.
 * XAML and the field/push blocks below are generated from one script, keep them in sync.
 */
import {
  Component,
  CustomUiComponent,
  ExecuteOn,
  NetworkingService,
  OnEntityStartEvent,
  OnWorldUpdateEvent,
  UiViewModel,
  component,
  subscribe,
  uiViewModel,
} from 'meta/worlds';
import type {EventSubscription, Maybe, OnWorldUpdateEventPayload, TextureAsset} from 'meta/worlds';
import {dcTexture} from './DcAssets';
import {chooseIntent} from './core/ai';
import {GAME_DATA} from './core/data';
import {applyHuman, createMatch, drainEvents, matchResult, stepAi, whoActs} from './core/matchController';
import type {Match, MatchEvent} from './core/matchController';
import {buildMatchView} from './core/matchView';
import type {MatchView, SpaceView} from './core/matchView';
import {createRng} from './core/rng';

const MATCH_SEED = 12345;
const MATCH_PLAYERS = 4;
/** Seconds between AI actions. */
const STEP_SECONDS = 0.6;
/** Safety stop: a match never needs this many intents. */
const MAX_STEPS = 5000;

@uiViewModel()
export class DcHudViewModel extends UiViewModel {
  public roundText: string = '';
  public turnText: string = '';
  public statusText: string = '';
  public tickerText: string = '';
  public ogreImage: Maybe<TextureAsset> = null;
  public castleImage: Maybe<TextureAsset> = null;
  public pawnImage: Maybe<TextureAsset> = null;
  public p0Show: boolean = false;
  public p0Name: string = '';
  public p0Gold: string = '';
  public p0Sets: string = '';
  public p0Turn: boolean = false;
  public p0Opacity: number = 1;
  public p0C0: boolean = false;
  public p0C1: boolean = false;
  public p0C2: boolean = false;
  public p0C3: boolean = false;
  public p1Show: boolean = false;
  public p1Name: string = '';
  public p1Gold: string = '';
  public p1Sets: string = '';
  public p1Turn: boolean = false;
  public p1Opacity: number = 1;
  public p1C0: boolean = false;
  public p1C1: boolean = false;
  public p1C2: boolean = false;
  public p1C3: boolean = false;
  public p2Show: boolean = false;
  public p2Name: string = '';
  public p2Gold: string = '';
  public p2Sets: string = '';
  public p2Turn: boolean = false;
  public p2Opacity: number = 1;
  public p2C0: boolean = false;
  public p2C1: boolean = false;
  public p2C2: boolean = false;
  public p2C3: boolean = false;
  public p3Show: boolean = false;
  public p3Name: string = '';
  public p3Gold: string = '';
  public p3Sets: string = '';
  public p3Turn: boolean = false;
  public p3Opacity: number = 1;
  public p3C0: boolean = false;
  public p3C1: boolean = false;
  public p3C2: boolean = false;
  public p3C3: boolean = false;
  public s0Card: Maybe<TextureAsset> = null;
  public s0Name: string = '';
  public s0L1: string = '';
  public s0L2: string = '';
  public s0Here: boolean = false;
  public s0Ogre: boolean = false;
  public s0Castle: boolean = false;
  public s0O0: boolean = false;
  public s0O1: boolean = false;
  public s0O2: boolean = false;
  public s0O3: boolean = false;
  public s0P0: boolean = false;
  public s0P1: boolean = false;
  public s0P2: boolean = false;
  public s0P3: boolean = false;
  public s1Card: Maybe<TextureAsset> = null;
  public s1Name: string = '';
  public s1L1: string = '';
  public s1L2: string = '';
  public s1Here: boolean = false;
  public s1Ogre: boolean = false;
  public s1Castle: boolean = false;
  public s1O0: boolean = false;
  public s1O1: boolean = false;
  public s1O2: boolean = false;
  public s1O3: boolean = false;
  public s1P0: boolean = false;
  public s1P1: boolean = false;
  public s1P2: boolean = false;
  public s1P3: boolean = false;
  public s2Card: Maybe<TextureAsset> = null;
  public s2Name: string = '';
  public s2L1: string = '';
  public s2L2: string = '';
  public s2Here: boolean = false;
  public s2Ogre: boolean = false;
  public s2Castle: boolean = false;
  public s2O0: boolean = false;
  public s2O1: boolean = false;
  public s2O2: boolean = false;
  public s2O3: boolean = false;
  public s2P0: boolean = false;
  public s2P1: boolean = false;
  public s2P2: boolean = false;
  public s2P3: boolean = false;
  public s3Card: Maybe<TextureAsset> = null;
  public s3Name: string = '';
  public s3L1: string = '';
  public s3L2: string = '';
  public s3Here: boolean = false;
  public s3Ogre: boolean = false;
  public s3Castle: boolean = false;
  public s3O0: boolean = false;
  public s3O1: boolean = false;
  public s3O2: boolean = false;
  public s3O3: boolean = false;
  public s3P0: boolean = false;
  public s3P1: boolean = false;
  public s3P2: boolean = false;
  public s3P3: boolean = false;
  public s4Card: Maybe<TextureAsset> = null;
  public s4Name: string = '';
  public s4L1: string = '';
  public s4L2: string = '';
  public s4Here: boolean = false;
  public s4Ogre: boolean = false;
  public s4Castle: boolean = false;
  public s4O0: boolean = false;
  public s4O1: boolean = false;
  public s4O2: boolean = false;
  public s4O3: boolean = false;
  public s4P0: boolean = false;
  public s4P1: boolean = false;
  public s4P2: boolean = false;
  public s4P3: boolean = false;
  public s5Card: Maybe<TextureAsset> = null;
  public s5Name: string = '';
  public s5L1: string = '';
  public s5L2: string = '';
  public s5Here: boolean = false;
  public s5Ogre: boolean = false;
  public s5Castle: boolean = false;
  public s5O0: boolean = false;
  public s5O1: boolean = false;
  public s5O2: boolean = false;
  public s5O3: boolean = false;
  public s5P0: boolean = false;
  public s5P1: boolean = false;
  public s5P2: boolean = false;
  public s5P3: boolean = false;
  public s6Card: Maybe<TextureAsset> = null;
  public s6Name: string = '';
  public s6L1: string = '';
  public s6L2: string = '';
  public s6Here: boolean = false;
  public s6Ogre: boolean = false;
  public s6Castle: boolean = false;
  public s6O0: boolean = false;
  public s6O1: boolean = false;
  public s6O2: boolean = false;
  public s6O3: boolean = false;
  public s6P0: boolean = false;
  public s6P1: boolean = false;
  public s6P2: boolean = false;
  public s6P3: boolean = false;
  public s7Card: Maybe<TextureAsset> = null;
  public s7Name: string = '';
  public s7L1: string = '';
  public s7L2: string = '';
  public s7Here: boolean = false;
  public s7Ogre: boolean = false;
  public s7Castle: boolean = false;
  public s7O0: boolean = false;
  public s7O1: boolean = false;
  public s7O2: boolean = false;
  public s7O3: boolean = false;
  public s7P0: boolean = false;
  public s7P1: boolean = false;
  public s7P2: boolean = false;
  public s7P3: boolean = false;
  public s8Card: Maybe<TextureAsset> = null;
  public s8Name: string = '';
  public s8L1: string = '';
  public s8L2: string = '';
  public s8Here: boolean = false;
  public s8Ogre: boolean = false;
  public s8Castle: boolean = false;
  public s8O0: boolean = false;
  public s8O1: boolean = false;
  public s8O2: boolean = false;
  public s8O3: boolean = false;
  public s8P0: boolean = false;
  public s8P1: boolean = false;
  public s8P2: boolean = false;
  public s8P3: boolean = false;
  public s9Card: Maybe<TextureAsset> = null;
  public s9Name: string = '';
  public s9L1: string = '';
  public s9L2: string = '';
  public s9Here: boolean = false;
  public s9Ogre: boolean = false;
  public s9Castle: boolean = false;
  public s9O0: boolean = false;
  public s9O1: boolean = false;
  public s9O2: boolean = false;
  public s9O3: boolean = false;
  public s9P0: boolean = false;
  public s9P1: boolean = false;
  public s9P2: boolean = false;
  public s9P3: boolean = false;
  public s10Card: Maybe<TextureAsset> = null;
  public s10Name: string = '';
  public s10L1: string = '';
  public s10L2: string = '';
  public s10Here: boolean = false;
  public s10Ogre: boolean = false;
  public s10Castle: boolean = false;
  public s10O0: boolean = false;
  public s10O1: boolean = false;
  public s10O2: boolean = false;
  public s10O3: boolean = false;
  public s10P0: boolean = false;
  public s10P1: boolean = false;
  public s10P2: boolean = false;
  public s10P3: boolean = false;
  public s11Card: Maybe<TextureAsset> = null;
  public s11Name: string = '';
  public s11L1: string = '';
  public s11L2: string = '';
  public s11Here: boolean = false;
  public s11Ogre: boolean = false;
  public s11Castle: boolean = false;
  public s11O0: boolean = false;
  public s11O1: boolean = false;
  public s11O2: boolean = false;
  public s11O3: boolean = false;
  public s11P0: boolean = false;
  public s11P1: boolean = false;
  public s11P2: boolean = false;
  public s11P3: boolean = false;
  public s12Card: Maybe<TextureAsset> = null;
  public s12Name: string = '';
  public s12L1: string = '';
  public s12L2: string = '';
  public s12Here: boolean = false;
  public s12Ogre: boolean = false;
  public s12Castle: boolean = false;
  public s12O0: boolean = false;
  public s12O1: boolean = false;
  public s12O2: boolean = false;
  public s12O3: boolean = false;
  public s12P0: boolean = false;
  public s12P1: boolean = false;
  public s12P2: boolean = false;
  public s12P3: boolean = false;
  public s13Card: Maybe<TextureAsset> = null;
  public s13Name: string = '';
  public s13L1: string = '';
  public s13L2: string = '';
  public s13Here: boolean = false;
  public s13Ogre: boolean = false;
  public s13Castle: boolean = false;
  public s13O0: boolean = false;
  public s13O1: boolean = false;
  public s13O2: boolean = false;
  public s13O3: boolean = false;
  public s13P0: boolean = false;
  public s13P1: boolean = false;
  public s13P2: boolean = false;
  public s13P3: boolean = false;
  public s14Card: Maybe<TextureAsset> = null;
  public s14Name: string = '';
  public s14L1: string = '';
  public s14L2: string = '';
  public s14Here: boolean = false;
  public s14Ogre: boolean = false;
  public s14Castle: boolean = false;
  public s14O0: boolean = false;
  public s14O1: boolean = false;
  public s14O2: boolean = false;
  public s14O3: boolean = false;
  public s14P0: boolean = false;
  public s14P1: boolean = false;
  public s14P2: boolean = false;
  public s14P3: boolean = false;
  public s15Card: Maybe<TextureAsset> = null;
  public s15Name: string = '';
  public s15L1: string = '';
  public s15L2: string = '';
  public s15Here: boolean = false;
  public s15Ogre: boolean = false;
  public s15Castle: boolean = false;
  public s15O0: boolean = false;
  public s15O1: boolean = false;
  public s15O2: boolean = false;
  public s15O3: boolean = false;
  public s15P0: boolean = false;
  public s15P1: boolean = false;
  public s15P2: boolean = false;
  public s15P3: boolean = false;
  public s16Card: Maybe<TextureAsset> = null;
  public s16Name: string = '';
  public s16L1: string = '';
  public s16L2: string = '';
  public s16Here: boolean = false;
  public s16Ogre: boolean = false;
  public s16Castle: boolean = false;
  public s16O0: boolean = false;
  public s16O1: boolean = false;
  public s16O2: boolean = false;
  public s16O3: boolean = false;
  public s16P0: boolean = false;
  public s16P1: boolean = false;
  public s16P2: boolean = false;
  public s16P3: boolean = false;
  public s17Card: Maybe<TextureAsset> = null;
  public s17Name: string = '';
  public s17L1: string = '';
  public s17L2: string = '';
  public s17Here: boolean = false;
  public s17Ogre: boolean = false;
  public s17Castle: boolean = false;
  public s17O0: boolean = false;
  public s17O1: boolean = false;
  public s17O2: boolean = false;
  public s17O3: boolean = false;
  public s17P0: boolean = false;
  public s17P1: boolean = false;
  public s17P2: boolean = false;
  public s17P3: boolean = false;
  public s18Card: Maybe<TextureAsset> = null;
  public s18Name: string = '';
  public s18L1: string = '';
  public s18L2: string = '';
  public s18Here: boolean = false;
  public s18Ogre: boolean = false;
  public s18Castle: boolean = false;
  public s18O0: boolean = false;
  public s18O1: boolean = false;
  public s18O2: boolean = false;
  public s18O3: boolean = false;
  public s18P0: boolean = false;
  public s18P1: boolean = false;
  public s18P2: boolean = false;
  public s18P3: boolean = false;
  public s19Card: Maybe<TextureAsset> = null;
  public s19Name: string = '';
  public s19L1: string = '';
  public s19L2: string = '';
  public s19Here: boolean = false;
  public s19Ogre: boolean = false;
  public s19Castle: boolean = false;
  public s19O0: boolean = false;
  public s19O1: boolean = false;
  public s19O2: boolean = false;
  public s19O3: boolean = false;
  public s19P0: boolean = false;
  public s19P1: boolean = false;
  public s19P2: boolean = false;
  public s19P3: boolean = false;
}

function colorIndex(hex: string): number {
  return GAME_DATA.playerColors.indexOf(hex);
}

function plain(s: string): string {
  return s.replace(/−/g, '-').replace(/’/g, "'");
}

function slotText(view: MatchView, sp: SpaceView): {l1: string; l2: string} {
  const l1 = sp.priceText ?? (sp.sideText !== null ? plain(sp.sideText) : '');
  let l2 = '';
  if (sp.ownerName !== null) l2 = `${sp.ownerName}  ${sp.tollText ?? ''}`;
  else if (sp.bribe !== null) l2 = `Bribe ${sp.bribe.amount} ${view.seats[sp.bribe.seat]?.name ?? ''}`;
  else if (sp.tollText !== null) l2 = sp.tollText;
  return {l1, l2};
}

function pawnMask(sp: SpaceView): boolean[] {
  const m = [false, false, false, false];
  for (const p of sp.pawns) {
    const c = colorIndex(p.color);
    if (c >= 0 && c < 4) m[c] = true;
  }
  return m;
}

const EDITION = (GAME_DATA.editions.dungeon ?? Object.values(GAME_DATA.editions)[0]) as unknown as {
  sets: Record<string, {name: string}>;
};

/** One event in words, or '' when it is not worth a ticker line. */
function describeEvent(match: Match, m: MatchEvent): string {
  const n = (seat: number | null): string => (seat === null ? 'nobody' : (match.game.players[seat]?.name ?? '?'));
  const setName = (g: string): string => EDITION.sets[g]?.name ?? g;
  const e = m.event;
  switch (e.type) {
    case 'rolled':
      return `${n(e.seat)} rolled ${e.total}`;
    case 'moved':
      return `${n(e.seat)} moved to space ${e.to}`;
    case 'bribed':
      return `${n(e.seat)} bribed ${e.amount} for ${setName(e.set)}`;
    case 'bribe_raised':
      return `${n(e.seat)} outbid ${n(e.previous)} for ${setName(e.set)} (${e.amount})`;
    case 'bought':
      return `${n(e.seat)} bought ${setName(e.set)} for ${e.price}`;
    case 'toll_paid':
      return `${n(e.seat)} paid ${e.amount} toll to ${n(e.owner)}`;
    case 'grace':
      return `${n(e.seat)} was spared a toll by ${n(e.owner)}`;
    case 'lucky':
      return `${n(e.seat)} found ${e.amount} gold`;
    case 'tough':
      return `${n(e.seat)} lost ${e.paid} gold`;
    case 'thief':
      return e.target === null ? `${n(e.seat)} found nothing to steal` : `${n(e.seat)} stole ${e.paid} from ${n(e.target)}`;
    case 'tribute':
      return `${n(e.seat)} collected ${e.total} tribute`;
    case 'fee_paid':
      return `${n(e.seat)} paid a ${e.paid} fee`;
    case 'reinforced':
      return `${n(e.seat)} added ${e.castle ? 'a castle' : 'an ogre'} to ${setName(e.set)}`;
    case 'doublecross':
      return `${n(e.seat)} doublecrossed ${setName(e.set)} (${e.outcome === 'set_lost' ? 'set lost' : 'ogre lost'})`;
    case 'siege':
      return `${n(e.seat)} besieged ${n(e.defender)}: ${e.win ? 'won' : 'failed'}`;
    case 'knocked_out':
      return `${n(e.seat)} is knocked out`;
    case 'timed_out':
      return `${n(e.seat)} ran out of time`;
    case 'game_over':
      return 'Game over';
    default:
      return '';
  }
}

function pushView(vm: DcHudViewModel, view: MatchView): void {
  vm.roundText = view.header.roundText;
  vm.turnText = plain(view.header.phaseText !== '' ? `${view.header.turnText}  ${view.header.phaseText}` : view.header.turnText);
  const prompt = view.header.promptText;
  vm.statusText = plain(prompt !== '' ? prompt : view.header.phaseText !== '' ? view.header.phaseText : view.header.turnText);
    {
      const s = view.seats[0];
      vm.p0Show = s !== undefined;
      vm.p0Name = s ? s.name : '';
      vm.p0Gold = s ? (s.isOut ? 'Knocked out' : s.goldText) : '';
      vm.p0Sets = s ? (s.setsOwned === 1 ? '1 set' : `${s.setsOwned} sets`) : '';
      vm.p0Turn = s ? s.isTurn : false;
      vm.p0Opacity = s && s.isOut ? 0.4 : 1;
      const c = s ? colorIndex(s.color) : -1;
      vm.p0C0 = c === 0;
      vm.p0C1 = c === 1;
      vm.p0C2 = c === 2;
      vm.p0C3 = c === 3;
    }
    {
      const s = view.seats[1];
      vm.p1Show = s !== undefined;
      vm.p1Name = s ? s.name : '';
      vm.p1Gold = s ? (s.isOut ? 'Knocked out' : s.goldText) : '';
      vm.p1Sets = s ? (s.setsOwned === 1 ? '1 set' : `${s.setsOwned} sets`) : '';
      vm.p1Turn = s ? s.isTurn : false;
      vm.p1Opacity = s && s.isOut ? 0.4 : 1;
      const c = s ? colorIndex(s.color) : -1;
      vm.p1C0 = c === 0;
      vm.p1C1 = c === 1;
      vm.p1C2 = c === 2;
      vm.p1C3 = c === 3;
    }
    {
      const s = view.seats[2];
      vm.p2Show = s !== undefined;
      vm.p2Name = s ? s.name : '';
      vm.p2Gold = s ? (s.isOut ? 'Knocked out' : s.goldText) : '';
      vm.p2Sets = s ? (s.setsOwned === 1 ? '1 set' : `${s.setsOwned} sets`) : '';
      vm.p2Turn = s ? s.isTurn : false;
      vm.p2Opacity = s && s.isOut ? 0.4 : 1;
      const c = s ? colorIndex(s.color) : -1;
      vm.p2C0 = c === 0;
      vm.p2C1 = c === 1;
      vm.p2C2 = c === 2;
      vm.p2C3 = c === 3;
    }
    {
      const s = view.seats[3];
      vm.p3Show = s !== undefined;
      vm.p3Name = s ? s.name : '';
      vm.p3Gold = s ? (s.isOut ? 'Knocked out' : s.goldText) : '';
      vm.p3Sets = s ? (s.setsOwned === 1 ? '1 set' : `${s.setsOwned} sets`) : '';
      vm.p3Turn = s ? s.isTurn : false;
      vm.p3Opacity = s && s.isOut ? 0.4 : 1;
      const c = s ? colorIndex(s.color) : -1;
      vm.p3C0 = c === 0;
      vm.p3C1 = c === 1;
      vm.p3C2 = c === 2;
      vm.p3C3 = c === 3;
    }
    {
      const sp = view.spaces[0]!;
      const t = slotText(view, sp);
      vm.s0Card = dcTexture(sp.cardKey);
      vm.s0Name = sp.name;
      vm.s0L1 = t.l1;
      vm.s0L2 = t.l2;
      vm.s0Here = sp.isCurrentPlayerHere;
      vm.s0Ogre = sp.ogres > 0;
      vm.s0Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s0O0 = o === 0;
      vm.s0O1 = o === 1;
      vm.s0O2 = o === 2;
      vm.s0O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s0P0 = pw[0];
      vm.s0P1 = pw[1];
      vm.s0P2 = pw[2];
      vm.s0P3 = pw[3];
    }
    {
      const sp = view.spaces[1]!;
      const t = slotText(view, sp);
      vm.s1Card = dcTexture(sp.cardKey);
      vm.s1Name = sp.name;
      vm.s1L1 = t.l1;
      vm.s1L2 = t.l2;
      vm.s1Here = sp.isCurrentPlayerHere;
      vm.s1Ogre = sp.ogres > 0;
      vm.s1Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s1O0 = o === 0;
      vm.s1O1 = o === 1;
      vm.s1O2 = o === 2;
      vm.s1O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s1P0 = pw[0];
      vm.s1P1 = pw[1];
      vm.s1P2 = pw[2];
      vm.s1P3 = pw[3];
    }
    {
      const sp = view.spaces[2]!;
      const t = slotText(view, sp);
      vm.s2Card = dcTexture(sp.cardKey);
      vm.s2Name = sp.name;
      vm.s2L1 = t.l1;
      vm.s2L2 = t.l2;
      vm.s2Here = sp.isCurrentPlayerHere;
      vm.s2Ogre = sp.ogres > 0;
      vm.s2Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s2O0 = o === 0;
      vm.s2O1 = o === 1;
      vm.s2O2 = o === 2;
      vm.s2O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s2P0 = pw[0];
      vm.s2P1 = pw[1];
      vm.s2P2 = pw[2];
      vm.s2P3 = pw[3];
    }
    {
      const sp = view.spaces[3]!;
      const t = slotText(view, sp);
      vm.s3Card = dcTexture(sp.cardKey);
      vm.s3Name = sp.name;
      vm.s3L1 = t.l1;
      vm.s3L2 = t.l2;
      vm.s3Here = sp.isCurrentPlayerHere;
      vm.s3Ogre = sp.ogres > 0;
      vm.s3Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s3O0 = o === 0;
      vm.s3O1 = o === 1;
      vm.s3O2 = o === 2;
      vm.s3O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s3P0 = pw[0];
      vm.s3P1 = pw[1];
      vm.s3P2 = pw[2];
      vm.s3P3 = pw[3];
    }
    {
      const sp = view.spaces[4]!;
      const t = slotText(view, sp);
      vm.s4Card = dcTexture(sp.cardKey);
      vm.s4Name = sp.name;
      vm.s4L1 = t.l1;
      vm.s4L2 = t.l2;
      vm.s4Here = sp.isCurrentPlayerHere;
      vm.s4Ogre = sp.ogres > 0;
      vm.s4Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s4O0 = o === 0;
      vm.s4O1 = o === 1;
      vm.s4O2 = o === 2;
      vm.s4O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s4P0 = pw[0];
      vm.s4P1 = pw[1];
      vm.s4P2 = pw[2];
      vm.s4P3 = pw[3];
    }
    {
      const sp = view.spaces[5]!;
      const t = slotText(view, sp);
      vm.s5Card = dcTexture(sp.cardKey);
      vm.s5Name = sp.name;
      vm.s5L1 = t.l1;
      vm.s5L2 = t.l2;
      vm.s5Here = sp.isCurrentPlayerHere;
      vm.s5Ogre = sp.ogres > 0;
      vm.s5Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s5O0 = o === 0;
      vm.s5O1 = o === 1;
      vm.s5O2 = o === 2;
      vm.s5O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s5P0 = pw[0];
      vm.s5P1 = pw[1];
      vm.s5P2 = pw[2];
      vm.s5P3 = pw[3];
    }
    {
      const sp = view.spaces[6]!;
      const t = slotText(view, sp);
      vm.s6Card = dcTexture(sp.cardKey);
      vm.s6Name = sp.name;
      vm.s6L1 = t.l1;
      vm.s6L2 = t.l2;
      vm.s6Here = sp.isCurrentPlayerHere;
      vm.s6Ogre = sp.ogres > 0;
      vm.s6Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s6O0 = o === 0;
      vm.s6O1 = o === 1;
      vm.s6O2 = o === 2;
      vm.s6O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s6P0 = pw[0];
      vm.s6P1 = pw[1];
      vm.s6P2 = pw[2];
      vm.s6P3 = pw[3];
    }
    {
      const sp = view.spaces[7]!;
      const t = slotText(view, sp);
      vm.s7Card = dcTexture(sp.cardKey);
      vm.s7Name = sp.name;
      vm.s7L1 = t.l1;
      vm.s7L2 = t.l2;
      vm.s7Here = sp.isCurrentPlayerHere;
      vm.s7Ogre = sp.ogres > 0;
      vm.s7Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s7O0 = o === 0;
      vm.s7O1 = o === 1;
      vm.s7O2 = o === 2;
      vm.s7O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s7P0 = pw[0];
      vm.s7P1 = pw[1];
      vm.s7P2 = pw[2];
      vm.s7P3 = pw[3];
    }
    {
      const sp = view.spaces[8]!;
      const t = slotText(view, sp);
      vm.s8Card = dcTexture(sp.cardKey);
      vm.s8Name = sp.name;
      vm.s8L1 = t.l1;
      vm.s8L2 = t.l2;
      vm.s8Here = sp.isCurrentPlayerHere;
      vm.s8Ogre = sp.ogres > 0;
      vm.s8Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s8O0 = o === 0;
      vm.s8O1 = o === 1;
      vm.s8O2 = o === 2;
      vm.s8O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s8P0 = pw[0];
      vm.s8P1 = pw[1];
      vm.s8P2 = pw[2];
      vm.s8P3 = pw[3];
    }
    {
      const sp = view.spaces[9]!;
      const t = slotText(view, sp);
      vm.s9Card = dcTexture(sp.cardKey);
      vm.s9Name = sp.name;
      vm.s9L1 = t.l1;
      vm.s9L2 = t.l2;
      vm.s9Here = sp.isCurrentPlayerHere;
      vm.s9Ogre = sp.ogres > 0;
      vm.s9Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s9O0 = o === 0;
      vm.s9O1 = o === 1;
      vm.s9O2 = o === 2;
      vm.s9O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s9P0 = pw[0];
      vm.s9P1 = pw[1];
      vm.s9P2 = pw[2];
      vm.s9P3 = pw[3];
    }
    {
      const sp = view.spaces[10]!;
      const t = slotText(view, sp);
      vm.s10Card = dcTexture(sp.cardKey);
      vm.s10Name = sp.name;
      vm.s10L1 = t.l1;
      vm.s10L2 = t.l2;
      vm.s10Here = sp.isCurrentPlayerHere;
      vm.s10Ogre = sp.ogres > 0;
      vm.s10Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s10O0 = o === 0;
      vm.s10O1 = o === 1;
      vm.s10O2 = o === 2;
      vm.s10O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s10P0 = pw[0];
      vm.s10P1 = pw[1];
      vm.s10P2 = pw[2];
      vm.s10P3 = pw[3];
    }
    {
      const sp = view.spaces[11]!;
      const t = slotText(view, sp);
      vm.s11Card = dcTexture(sp.cardKey);
      vm.s11Name = sp.name;
      vm.s11L1 = t.l1;
      vm.s11L2 = t.l2;
      vm.s11Here = sp.isCurrentPlayerHere;
      vm.s11Ogre = sp.ogres > 0;
      vm.s11Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s11O0 = o === 0;
      vm.s11O1 = o === 1;
      vm.s11O2 = o === 2;
      vm.s11O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s11P0 = pw[0];
      vm.s11P1 = pw[1];
      vm.s11P2 = pw[2];
      vm.s11P3 = pw[3];
    }
    {
      const sp = view.spaces[12]!;
      const t = slotText(view, sp);
      vm.s12Card = dcTexture(sp.cardKey);
      vm.s12Name = sp.name;
      vm.s12L1 = t.l1;
      vm.s12L2 = t.l2;
      vm.s12Here = sp.isCurrentPlayerHere;
      vm.s12Ogre = sp.ogres > 0;
      vm.s12Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s12O0 = o === 0;
      vm.s12O1 = o === 1;
      vm.s12O2 = o === 2;
      vm.s12O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s12P0 = pw[0];
      vm.s12P1 = pw[1];
      vm.s12P2 = pw[2];
      vm.s12P3 = pw[3];
    }
    {
      const sp = view.spaces[13]!;
      const t = slotText(view, sp);
      vm.s13Card = dcTexture(sp.cardKey);
      vm.s13Name = sp.name;
      vm.s13L1 = t.l1;
      vm.s13L2 = t.l2;
      vm.s13Here = sp.isCurrentPlayerHere;
      vm.s13Ogre = sp.ogres > 0;
      vm.s13Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s13O0 = o === 0;
      vm.s13O1 = o === 1;
      vm.s13O2 = o === 2;
      vm.s13O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s13P0 = pw[0];
      vm.s13P1 = pw[1];
      vm.s13P2 = pw[2];
      vm.s13P3 = pw[3];
    }
    {
      const sp = view.spaces[14]!;
      const t = slotText(view, sp);
      vm.s14Card = dcTexture(sp.cardKey);
      vm.s14Name = sp.name;
      vm.s14L1 = t.l1;
      vm.s14L2 = t.l2;
      vm.s14Here = sp.isCurrentPlayerHere;
      vm.s14Ogre = sp.ogres > 0;
      vm.s14Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s14O0 = o === 0;
      vm.s14O1 = o === 1;
      vm.s14O2 = o === 2;
      vm.s14O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s14P0 = pw[0];
      vm.s14P1 = pw[1];
      vm.s14P2 = pw[2];
      vm.s14P3 = pw[3];
    }
    {
      const sp = view.spaces[15]!;
      const t = slotText(view, sp);
      vm.s15Card = dcTexture(sp.cardKey);
      vm.s15Name = sp.name;
      vm.s15L1 = t.l1;
      vm.s15L2 = t.l2;
      vm.s15Here = sp.isCurrentPlayerHere;
      vm.s15Ogre = sp.ogres > 0;
      vm.s15Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s15O0 = o === 0;
      vm.s15O1 = o === 1;
      vm.s15O2 = o === 2;
      vm.s15O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s15P0 = pw[0];
      vm.s15P1 = pw[1];
      vm.s15P2 = pw[2];
      vm.s15P3 = pw[3];
    }
    {
      const sp = view.spaces[16]!;
      const t = slotText(view, sp);
      vm.s16Card = dcTexture(sp.cardKey);
      vm.s16Name = sp.name;
      vm.s16L1 = t.l1;
      vm.s16L2 = t.l2;
      vm.s16Here = sp.isCurrentPlayerHere;
      vm.s16Ogre = sp.ogres > 0;
      vm.s16Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s16O0 = o === 0;
      vm.s16O1 = o === 1;
      vm.s16O2 = o === 2;
      vm.s16O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s16P0 = pw[0];
      vm.s16P1 = pw[1];
      vm.s16P2 = pw[2];
      vm.s16P3 = pw[3];
    }
    {
      const sp = view.spaces[17]!;
      const t = slotText(view, sp);
      vm.s17Card = dcTexture(sp.cardKey);
      vm.s17Name = sp.name;
      vm.s17L1 = t.l1;
      vm.s17L2 = t.l2;
      vm.s17Here = sp.isCurrentPlayerHere;
      vm.s17Ogre = sp.ogres > 0;
      vm.s17Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s17O0 = o === 0;
      vm.s17O1 = o === 1;
      vm.s17O2 = o === 2;
      vm.s17O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s17P0 = pw[0];
      vm.s17P1 = pw[1];
      vm.s17P2 = pw[2];
      vm.s17P3 = pw[3];
    }
    {
      const sp = view.spaces[18]!;
      const t = slotText(view, sp);
      vm.s18Card = dcTexture(sp.cardKey);
      vm.s18Name = sp.name;
      vm.s18L1 = t.l1;
      vm.s18L2 = t.l2;
      vm.s18Here = sp.isCurrentPlayerHere;
      vm.s18Ogre = sp.ogres > 0;
      vm.s18Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s18O0 = o === 0;
      vm.s18O1 = o === 1;
      vm.s18O2 = o === 2;
      vm.s18O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s18P0 = pw[0];
      vm.s18P1 = pw[1];
      vm.s18P2 = pw[2];
      vm.s18P3 = pw[3];
    }
    {
      const sp = view.spaces[19]!;
      const t = slotText(view, sp);
      vm.s19Card = dcTexture(sp.cardKey);
      vm.s19Name = sp.name;
      vm.s19L1 = t.l1;
      vm.s19L2 = t.l2;
      vm.s19Here = sp.isCurrentPlayerHere;
      vm.s19Ogre = sp.ogres > 0;
      vm.s19Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s19O0 = o === 0;
      vm.s19O1 = o === 1;
      vm.s19O2 = o === 2;
      vm.s19O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s19P0 = pw[0];
      vm.s19P1 = pw[1];
      vm.s19P2 = pw[2];
      vm.s19P3 = pw[3];
    }
}

/** One AI action for whoever must act. The human seat (all seats are AI in this step) is driven by chooseIntent through applyHuman, mirroring stepAi. */
function advance(match: Match): MatchEvent[] {
  const a = whoActs(match);
  if (a === null) return [];
  if (!a.human) return stepAi(match);
  const g = match.game;
  const persona = g.players[a.seat]!.persona ?? 'balanced';
  const rng = createRng(0);
  rng.setState(match.botRng[a.seat]!);
  const intent = chooseIntent(g, a.seat, persona, rng);
  match.botRng[a.seat] = rng.getState();
  const r = applyHuman(match, intent);
  if (!r.ok) throw new Error(`human-seat AI intent rejected: seat=${a.seat} reason=${r.reason}`);
  return r.events;
}

@component()
export class DcHud extends Component {
  private viewModel: DcHudViewModel = new DcHudViewModel();
  private match: Match | null = null;
  private tick: EventSubscription | null = null;
  private elapsed: number = 0;
  private ticker: string = 'Match starting';

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
    try {
      const customUi = this.entity.getComponent(CustomUiComponent);
      if (!customUi) throw new Error('DcHud entity has no CustomUiComponent');
      this.viewModel = new DcHudViewModel();
      this.viewModel.ogreImage = dcTexture('ogre');
      this.viewModel.castleImage = dcTexture('castle');
      this.viewModel.pawnImage = dcTexture('pawn');
      this.match = createMatch({seed: MATCH_SEED, players: MATCH_PLAYERS});
      this.render();
      customUi.dataContext = this.viewModel;
      console.log(`[DcMatch] started seed=${MATCH_SEED} players=${MATCH_PLAYERS}`);
      this.tick = this.subscribe(OnWorldUpdateEvent, (ev: OnWorldUpdateEventPayload) => this.onTick(ev));
    } catch (e) {
      console.log(`[DcMatch] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private render(): void {
    const match = this.match;
    if (match === null) return;
    const view = buildMatchView(match.game, match.humanSeat);
    pushView(this.viewModel, view);
    this.viewModel.tickerText = this.ticker;
  }

  private stopTicking(): void {
    this.tick?.disconnect();
    this.tick = null;
  }

  private onTick(ev: OnWorldUpdateEventPayload): void {
    const match = this.match;
    if (match === null) return;
    this.elapsed += ev.deltaTime;
    if (this.elapsed < STEP_SECONDS) return;
    this.elapsed = 0;
    try {
      if (match.step >= MAX_STEPS) throw new Error(`no result after ${MAX_STEPS} steps`);
      const events = advance(match);
      drainEvents(match);
      for (let i = events.length - 1; i >= 0; i--) {
        const text = describeEvent(match, events[i]!);
        if (text !== '') {
          this.ticker = text;
          break;
        }
      }
      this.render();
      const result = matchResult(match);
      if (result !== null) {
        const winner = result.winner !== null ? (match.game.players[result.winner]?.name ?? '?') : 'none';
        this.viewModel.statusText = result.winner !== null ? `Game over: ${winner} wins (${result.reason})` : `Game over: no winner (${result.reason})`;
        console.log(`[DcMatch] ended winner=${winner} reason=${result.reason} steps=${match.step}`);
        this.stopTicking();
      }
    } catch (e) {
      this.stopTicking();
      console.log(`[DcMatch] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
