/**
 * Coach text for the tutorial: templates with {tokens}, resolved per edition from the game data (web design-docs/
 * tutorial-script.md section 6). No edition word is hard-coded in the templates: names, amounts and counts all come from
 * the edition block and GAME_DATA, so a pirates or gangs render needs no edits.
 *
 * Port of the web src/tutorial/coach-text.ts. The web imports words()/edition()/fmt()/aOrAn()/cap() from src/ui/theme.ts and
 * src/ui/words.ts; scripts/core has no ui layer, so the few of those this file needs are inlined below (edition, fmt,
 * aOrAn, cap, and the subset of words() the tokens use). Their bodies are copies.
 */
import { GAME_DATA, suddenDeathTarget } from '../data';
import type { EditionId } from '../data';
import { setsOwned } from '../rules';
import type { GameState } from '../types';

export type Theme = EditionId;

export const COACH_TEMPLATES: Readonly<Record<string, string>> = {
  'tut.c1.1': 'Bribe for sets, collect {tolls} from rivals, and keep your {money}. Last player standing wins.',
  'tut.c1.2': "{Money} is life. The readout turns to warning, then danger color as a rival's {toll} gets close to your purse.",
  'tut.c1.3a': 'Roll the dice. In the bribe phase, landing on a set lets you bribe for it.',
  'tut.c1.3': 'You landed on a set. Bid the minimum: {minBid}.',
  'tut.c1.4a': 'Roll again. Another set means another bribe.',
  'tut.c1.4': 'Already leading a set? Each extra bribe costs {amt:engine.bribeSurchargePerSet} more. Bid the new minimum: {minBid}.',
  'tut.c1.5': 'A rival outbid you, so your bribe came back. Bid again on a later landing, or take another set.',
  'tut.c1.5a': 'Roll the dice. Passing Start ends your lap of the bribe phase.',
  'tut.c1.5p': 'You do not have to bribe. Pass your turn.',
  'tut.c1.6': 'Everyone has passed Start, so {openLc} is over. Each set goes to its top bidder.',
  'tut.c1.7': 'Colored squares beside each name show the sets they hold. A bribe still in play shows dimmer.',
  'tut.c1.8a': "Roll the dice. Landing on a rival's set means paying its {toll}.",
  'tut.c1.8': "You landed on a rival's set and paid its {toll}: {amt:defaults.rent2} for a pair, {amt:defaults.rent3} for a triple.",
  'tut.c1.9': 'Rivals pay you the same {toll} when they land on your sets.',
  'tut.c2.1': "The {tough} took the rival's last {money}. {koRule}",
  'tut.c2.2a': 'Roll the dice. Landing on the {thief} lets you steal from a rival.',
  'tut.c2.2': 'The {thief} steals {amt:thief.steal} from a rival. Pick the highlighted rival.',
  'tut.c2.3a': 'Roll the dice and see where you land.',
  'tut.c2.3': 'You landed on {lucky}. It pays you {money}. The card shows how much.',
  'tut.c2.4a': 'Roll the dice. After {openLc}, a set nobody owns can be bought.',
  'tut.c2.4': 'After {openLc}, an unowned set is bought at its price. Buy this one.',
  'tut.c2.5a': 'Roll the dice.',
  'tut.c2.5b': 'You are on a set nobody owns. Buy it at its price.',
  'tut.c2.5': '{Swing}: step ahead, step back, or {swingAcross}. Choose across.',
  'tut.c3.1': 'Land on your own set to add {unitA} for {amt:defaults.housePrice}: +{n:engine.reinforcementAttackBonus} to attack and defense. Extras add no more but are spare lives.',
  // Reworded (no timers): the web line ended "Tap to dismiss it, or wait." because the pop-up closed itself after a delay.
  'tut.c3.2': 'This pop-up says what the piece does. Tap to dismiss it.',
  'tut.c3.3': '{siege}: before rolling, attack a set beside one of yours that has {unitA}. Tap the highlighted target.',
  'tut.c3.4': 'Each side rolls one die. A set with {unitA} adds +{n:engine.reinforcementAttackBonus}, however many. Beat their total to win. Ties go to the defender.',
  'tut.c3.5': 'A {siege} costs {amt:defaults.siegeFee} up front. The defender gets it if they hold. If you win, it goes to the bank.',
  'tut.c3.6a': 'Roll the dice. Land on your own set to build {castleA} there.',
  'tut.c3.6': '{castleA} costs {amt:castle.price}. It adds {amt:castle.tollBonus} to its card’s {toll} and +{n:castle.defense} to its set’s defense; extras add {toll} only. It cannot attack.',
  'tut.c3.7': 'One card holds {unitA} or {castleA}, never both. A set with one of each defends with +{n:engine.reinforcementAttackBonus} and +{n:castle.defense} together.',
  'tut.c3.8': 'A rival rolled doubles on its own set with no {unit} or {castle}, so it lost the whole set.',
  'tut.c3.9a': 'Roll the dice. Doubles on your own set is a double cross.',
  'tut.c3.9': 'You rolled doubles on your own set: a double cross. With {unitA} there, you lose just one {unit}.',
  'tut.c4.1': 'Own {n:sd} sets when your turn ends and you win. You hold {n:have}: one to go.',
  'tut.c4.2a': 'Roll the dice. Land on a set nobody owns to buy it.',
  'tut.c4.2': 'Buy the last set now.',
  'tut.c4.3': 'Normal: events pop up and wait for your tap. Fast: pop-ups go away on their own, so turns move faster. Change it in the menu.',
  'tut.c4.4': 'Ready for a real match?',
};

/** Hints shown when the player does something the current step does not allow (web spec section 6). */
export const HINT_TEMPLATES: Readonly<Record<string, string>> = {
  'hint.roll': 'Roll the dice to continue.',
  'hint.bribe': 'Bid the minimum: {minBid}.',
  'hint.buy': 'Buy this set to continue.',
  'hint.reinforce': 'Add {unitA} to continue.',
  'hint.castle': 'Build {castleA} to continue.',
  'hint.swing': 'Choose across to continue.',
  'hint.thief': 'Pick the highlighted rival.',
  'hint.siege': 'Tap the highlighted target.',
  'hint.pass': 'Pass your turn to continue.',
  // Reworded: the web said "Press Next" (a mouse or keyboard verb).
  'hint.next': 'Tap Next to continue.',
  'hint.wait': 'Wait for the rivals to finish their turn.',
  // Only shown when the screen layer opts into explicit presentation holds (TutorialControllerDeps.holdForPresentation).
  'hint.present': 'One moment, the table is still showing what happened.',
  'hint.pace': 'Choose Normal or Fast to continue.',
  'hint.card': 'Choose how to continue.',
};

export interface CoachContext {
  theme: Theme;
  state?: GameState | null;
  /** The live bribe minimum (from the prompt, or the scripted amount when no prompt is open yet). */
  minBid?: number;
  /** The local seat, for {n:have}. */
  seat?: number;
}

/* ---------- inlined from the web src/ui/theme.ts and src/ui/words.ts ---------- */

interface Edition {
  label: string;
  tollWord: string;
  unit: string;
  unitPlural: string;
  castle: string;
  attackName: string;
  attackVerb: string;
  knockoutRule: string;
  moneyPrefix: string;
  moneySuffix: string;
  lucky: { name: string };
  tough: { name: string };
  thief: { name: string };
  swing: { name: string; acrossText: string };
}

function edition(theme: Theme): Edition {
  const e = GAME_DATA.editions[theme] ?? GAME_DATA.editions.dungeon;
  return e as unknown as Edition;
}

/** An amount in the edition's currency. */
export function fmt(theme: Theme, n: number): string {
  const ed = edition(theme);
  return `${ed.moneyPrefix}${n}${ed.moneySuffix}`;
}

export function aOrAn(word: string): string {
  return /^[aeiou]/i.test(word) ? 'an' : 'a';
}

/** Sentence-case a string (edition text is written lowercase mid-sentence). */
export function cap(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/* ---------- tokens ---------- */

function dataNumber(path: string): number {
  let v: unknown = GAME_DATA;
  for (const part of path.split('.')) v = (v as Record<string, unknown> | undefined)?.[part];
  if (typeof v !== 'number') throw new Error(`coach text: no number at data path ${path}`);
  return v;
}

function tokenMap(ctx: CoachContext): Record<string, string> {
  const ed = edition(ctx.theme);
  const raw = (GAME_DATA.editions[ctx.theme] ?? GAME_DATA.editions.dungeon) as Record<string, unknown>;
  const lc = (s: string): string => s.toLowerCase();
  const m: Record<string, string> = {
    money: String(raw.money ?? 'gold'),
    toll: ed.tollWord,
    tolls: `${ed.tollWord}s`,
    unit: ed.unit,
    unitPl: ed.unitPlural,
    unitA: `${aOrAn(ed.unit)} ${ed.unit}`,
    castle: ed.castle,
    castleA: `${aOrAn(ed.castle)} ${ed.castle}`,
    siege: ed.attackName,
    siegeVerb: ed.attackVerb,
    place: String(raw.boardWord ?? 'board'),
    open: 'Bribe phase',
    openLc: 'the bribe phase',
    lucky: lc(ed.lucky.name),
    Lucky: ed.lucky.name,
    tough: lc(ed.tough.name),
    thief: lc(ed.thief.name),
    swing: lc(ed.swing.name),
    Swing: ed.swing.name,
    swingAcross: ed.swing.acrossText.replace(/^or\s+/i, ''),
    koRule: ed.knockoutRule,
  };
  if (ctx.minBid !== undefined) m.minBid = fmt(ctx.theme, ctx.minBid);
  return m;
}

/** Resolve one template. Throws on an unknown token so a typo or missing context cannot ship as raw braces. */
export function resolveText(template: string, ctx: CoachContext): string {
  const map = tokenMap(ctx);
  const out = template.replace(/\{([^}]+)\}/g, (_all, raw: string) => {
    if (raw.startsWith('amt:')) return fmt(ctx.theme, dataNumber(raw.slice(4)));
    if (raw.startsWith('n:')) {
      const key = raw.slice(2);
      if (key === 'sd') {
        if (!ctx.state) throw new Error('coach text: {n:sd} needs a state');
        return String(suddenDeathTarget(ctx.state.spaces.length));
      }
      if (key === 'have') {
        if (!ctx.state || ctx.seat === undefined) throw new Error('coach text: {n:have} needs a state and seat');
        return String(setsOwned(ctx.state, ctx.seat));
      }
      return String(dataNumber(key));
    }
    if (raw in map) return map[raw];
    // A capitalised form of a lower-case token ({Money}, {Castle}, {Toll}) applies cap().
    const lower = raw.charAt(0).toLowerCase() + raw.slice(1);
    if (raw !== lower && lower in map) return cap(map[lower]);
    throw new Error(`coach text: unresolved token {${raw}}`);
  });
  return cap(out);
}

export function coachText(key: string, ctx: CoachContext): string {
  const t = COACH_TEMPLATES[key] ?? HINT_TEMPLATES[key];
  if (t === undefined) throw new Error(`coach text: unknown key ${key}`);
  return resolveText(t, ctx);
}

/* ---------- card text (the web coach-ui.ts held these as literals) ---------- */

/** One button on a card. `id` is what the screen passes to TutorialController.chooseCard / TutorialSession.chooseCard. */
export interface CardChoice {
  id: string;
  label: string;
  primary?: boolean;
}

/** A modal card the screen must render. `art` names the picture the web showed (screen picks its own asset). */
export interface TutorialCard {
  kind: 'chapter' | 'pace' | 'finish' | 'confirm-skip' | 'welcome-back';
  title: string;
  body: string;
  choices: CardChoice[];
  chapter?: 1 | 2 | 3 | 4;
  /** finish card: true when this finish unlocked the "Learned the Ropes" achievement. */
  awarded?: boolean;
}

export const NOTICE_RESTART = 'This lesson needs to restart.';
export const STATUS_PRESENTING = 'Watch the table.';
export const STATUS_WAITING = 'Watching the rivals play. Your turn is coming.';

export function chapterCard(chapter: 1 | 2 | 3 | 4): TutorialCard {
  return {
    kind: 'chapter',
    chapter,
    title: `Chapter ${chapter} complete`,
    body: chapter === 4 ? 'Nice work.' : 'Your progress is saved. Continue to the next chapter, or stop here and come back later.',
    choices: [
      { id: 'continue', label: 'Continue', primary: true },
      { id: 'stop', label: 'Stop here' },
      { id: 'play', label: 'Play a real match' },
    ],
  };
}

export function paceCard(text: string): TutorialCard {
  return {
    kind: 'pace',
    title: 'Choose your pace',
    body: text,
    choices: [
      { id: 'normal', label: 'Normal', primary: true },
      { id: 'fast', label: 'Fast' },
    ],
  };
}

export function finishCard(text: string, awarded: boolean): TutorialCard {
  const name = GAME_DATA.achievements.find((a) => a.id === 'ropes')?.name ?? 'Learned the Ropes';
  return {
    kind: 'finish',
    awarded,
    title: 'You learned the ropes!',
    body: awarded ? `${text} Achievement unlocked: ${name}.` : text,
    choices: [
      { id: 'play', label: 'Play a real match', primary: true },
      { id: 'replay', label: 'Replay the tutorial' },
      { id: 'exit', label: 'Exit' },
    ],
  };
}

/** "Skip the tutorial?" confirmation. The screen owns whether it is showing; 'skip' calls skipTutorial(), 'keep' just closes it. */
export function confirmSkipCard(): TutorialCard {
  return {
    kind: 'confirm-skip',
    title: 'Skip the tutorial?',
    body: 'You can replay it any time from the menu. Skipping does not mark it as learned.',
    choices: [
      { id: 'skip', label: 'Skip tutorial', primary: true },
      { id: 'keep', label: 'Keep learning' },
    ],
  };
}

/** Shown on start when progress exists. 'resume' continues at `resumeChapter`; 'start-over' clears progress and starts chapter 1. */
export function welcomeBackCard(resumeChapter: 2 | 3 | 4): TutorialCard {
  return {
    kind: 'welcome-back',
    chapter: resumeChapter,
    title: 'Welcome back',
    body: `You finished chapter ${resumeChapter - 1}. Pick up where you left off, or start from the beginning.`,
    choices: [
      { id: 'resume', label: `Resume chapter ${resumeChapter}`, primary: true },
      { id: 'start-over', label: 'Start over' },
      { id: 'exit', label: 'Exit' },
    ],
  };
}
