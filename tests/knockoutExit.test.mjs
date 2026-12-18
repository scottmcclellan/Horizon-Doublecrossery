import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createMatch, whoActs, humanOptions, applyHuman, stepAi, matchResult} from '../scripts/core/matchController.ts';

// 2026-12-13 (knockout-1): the person knocked out mid-board on a run ends the run at once; the popup offers Main menu / New run.
// DcHud.ts imports the SDK, so its logic is pinned by text; the engine facts the HUD keys on are played for real.
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const HUD = read('scripts/DcHud.ts');
const XAML = read('UI/DcHud.xaml');

/** Plays seeded matches with a deliberately poor human (always the last legal option) until a step knocks the human out. */
function firstHumanKnockout(players, wantOver) {
  for (let seed = 1; seed <= 80; seed++) {
    const m = createMatch({seed, players});
    let guard = 0;
    while (whoActs(m) && guard++ < 20000) {
      let events;
      if (whoActs(m).human) {
        const opts = humanOptions(m);
        const r = applyHuman(m, opts[opts.length - 1]);
        assert.ok(r.ok, r.reason);
        events = r.events;
      } else events = stepAi(m);
      if (events.some((x) => x.event.type === 'knocked_out' && x.event.seat === m.humanSeat)) {
        if ((matchResult(m) !== null) === wantOver) return {m, events, seed};
        break;
      }
    }
  }
  return null;
}

for (const players of [3, 4]) {
  test(`engine ${players}p: a human knockout with the match still running is detectable the way the HUD computes exitOut`, () => {
    const hit = firstHumanKnockout(players, false);
    assert.ok(hit, 'a seed with a mid-match human knockout exists');
    const {m, events} = hit;
    // exactly the HUD's expressions
    assert.equal(matchResult(m), null);
    assert.ok(events.some((x) => x.event.type === 'knocked_out' && x.event.seat === m.humanSeat));
    assert.ok(!events.some((x) => x.kind === 'game_over'), 'no game_over in this step');
    assert.notEqual(m.game.step, 'over');
    assert.ok(m.game.players.filter((p) => !p.bankrupt && p.seat !== m.humanSeat).length >= 2 || players > 2, 'rivals remain');
    assert.equal(events.filter((x) => x.event.type === 'knocked_out' && x.event.seat === m.humanSeat).length, 1, 'one human knockout per step');
  });

  test(`engine ${players}p: a human knockout that ends the match arrives with game_over and matchResult set (old end flow)`, () => {
    const hit = firstHumanKnockout(players, true);
    assert.ok(hit, 'a seed where the human knockout ends the match exists');
    assert.notEqual(matchResult(hit.m), null);
    assert.ok(hit.events.some((x) => x.kind === 'game_over'), 'game_over in the same step');
    assert.equal(matchResult(hit.m).humanWon, false);
  });
}

test('source: exitOut conditions, settlement once, ended set', () => {
  assert.match(HUD, /const exitOut =\s*this\.run !== null && this\.run\.status === 'playing' && this\.variant !== null && this\.tut === null && this\.lesson === null && !this\.ended && matchResult\(match\) === null &&\s*events\.some\(\(x\) => x\.event\.type === 'knocked_out' && x\.event\.seat === match\.humanSeat\);/);
  assert.match(HUD, /const humanOut = exitOut && m\.event\.type === 'knocked_out' && m\.event\.seat === match\.humanSeat;/);
  assert.match(HUD, /if \(humanOut\) p\.exit = true;/);
  assert.match(HUD, /if \(!humanOut && \(p === null \|\| p\.battle === null\)\) \{/, 'no sound for the knockout event itself');
  assert.match(HUD, /if \(exitOut && this\.popups\.some\(\(x\) => x\.exit === true\)\) \{\s*[^\n]*\n\s*this\.ended = true;\s*console\.log\([^\n]*\);\s*this\.settleBoard\(false\);\s*\}/);
  assert.equal((HUD.match(/this\.settleBoard\(false\)/g) ?? []).length, 1);
  assert.equal((HUD.match(/this\.settleBoard\(/g) ?? []).length, 2, 'this path and the normal game_over path only');
  // runOnEnd is reached only through settleBoard, at once; the drain afterwards only awards the five tracker achievements
  assert.equal((HUD.match(/this\.runOnEnd\(/g) ?? []).length, 1, 'settleBoard only; drainWinChance no longer settles the run');
  // the normal path is guarded by the same flag, so a later game_over cannot settle again
  assert.match(HUD, /if \(result !== null && !this\.ended\) \{/);
  // the exit block sits before the normal end block and before saveStep (ended skips the snapshot write)
  const iExit = HUD.indexOf('this.settleBoard(false);');
  const iNormal = HUD.indexOf('this.settleBoard(result.humanWon);');
  const iSave = HUD.indexOf('if (!this.ended) this.saveStep(match);');
  assert.ok(iExit > 0 && iExit < iNormal && iNormal < iSave);
  assert.match(HUD, /exit\?: boolean;/);
  assert.match(HUD, /public showPopupExit: boolean = false;/);
});

test('source: popup is not dismissed by tap or fast pace; sounds', () => {
  assert.match(HUD, /if \(this\.popups\[0\]\?\.exit === true\) return;[^\n]*\n\s*this\.popupAge = 0;\s*this\.popups\.shift\(\);/);
  assert.match(HUD, /this\.popups\.length > 0 && this\.popups\[0\]\?\.exit !== true && this\.popups\[0\]\?\.holds !== true && this\.anim === null && getPace\(\) === 'fast'/);
  assert.match(HUD, /const exitPop = pop !== undefined && !battling && pop\.exit === true;/);
  assert.match(HUD, /if \(exitPop\) \{\s*\/\/[^\n]*\n\s*if \(this\.endSoundedFor !== match\) \{\s*this\.endSoundedFor = match;\s*dcFeedback\('runLost'\);\s*\}\s*\} else \{\s*dcFeedback\('popupOpen'\);/);
  assert.match(HUD, /vm\.showPopupExit = exitPop;/);
  assert.match(HUD, /function runGemsText\(run: RunState\): string \{\s*return `Gems earned \$\{run\.gemsEarned \+ favorGems\(run\.favors\) \+ run\.achGems\}`;/);
  assert.match(HUD, /\? \(this\.run !== null \? runGemsText\(this\.run\) : 'Your run is over'\)/, 'popup tap strip shows the gems line');
  // payout sound only fires from the end panel, which a null matchResult never shows
  assert.match(HUD, /const endShown = this\.ended && result !== null && this\.popups\.length === 0 && /, 'the end panel no longer waits for the win-chance drain');
  assert.ok(!/const endShown = [^\n]*endDrain/.test(HUD), 'endDrain is not part of the end-panel condition');
  assert.match(HUD, /const BUILD_STAMP = '\d{4}-\d{2}-\d{2}-[a-z]+-\d+';/);
});

test('source: both exits reset state (popups cleared by goToMenu and startMatch; ended reset)', () => {
  const menu = HUD.slice(HUD.indexOf('private goToMenu(): void {'), HUD.indexOf('private tapEndMenu(): void {'));
  assert.match(menu, /this\.popups = \[\];/);
  assert.match(menu, /this\.ended = false;/);
  assert.match(menu, /this\.payoutDue = false;/);
  assert.match(menu, /this\.clearMove\(\);/);
  // a lost run is not parked for resume
  assert.match(menu, /left\.status === 'playing'/);
  const start = HUD.slice(HUD.indexOf('private startMatch('), HUD.indexOf('private decidingAfterIntro'));
  assert.match(start, /this\.popups = \[\];/);
  assert.match(start, /this\.ended = false;/);
  assert.match(start, /this\.render\(\);/, 'render recomputes showPopupExit from the (empty) popup list');
  // the settlement clears the saved run: lost run status writes profile with no run and no snapshot
  assert.match(HUD, /this\.profile = profileAfterRun\(this\.profile, this\.run\);\s*this\.writeSave\(null, null\);/);
  assert.match(HUD, /private tapEndMenu\(\): void \{\s*if \(!this\.ended \|\| this\.endDrain !== null \|\| this\.stopOn \|\| this\.mapOn\) return;\s*this\.goToMenu\(\);/);
  assert.match(HUD, /private tapPlayAgain\(\): void \{\s*if \(!this\.ended \|\| this\.endDrain !== null \|\| this\.stopOn \|\| this\.mapOn\) return;/);
});

test('xaml: banner and plain knocked-out layouts, each with two exit buttons after the popup scrim, gated by showPopupExitArt / showPopupExitPlain', () => {
  const scrim = XAML.indexOf('Command="{Binding events.onPopupContinue}" Visibility="{Binding showPopup, Converter');
  const btn = (cmd, flag) => XAML.indexOf(`Command="{Binding events.${cmd}}" Visibility="{Binding ${flag}, Converter={StaticResource BoolToVis}}">`);
  const plainMenu = btn('onEndMenu', 'showPopupExitPlain');
  const plainAgain = btn('onPlayAgain', 'showPopupExitPlain');
  const artMenu = btn('onEndMenu', 'showPopupExitArt');
  const artAgain = btn('onPlayAgain', 'showPopupExitArt');
  assert.ok(scrim > 0 && plainMenu > scrim && plainAgain > plainMenu && artMenu > plainAgain && artAgain > artMenu, 'declared after the scrim, so they sit above it');
  assert.match(XAML, /Margin="130,1340,0,0" Width="400" Height="120"[^>]*\n\s*Command="\{Binding events\.onEndMenu\}" Visibility="\{Binding showPopupExitPlain/);
  assert.match(XAML, /Margin="550,1340,0,0" Width="400" Height="120"[^>]*\n\s*Command="\{Binding events\.onPlayAgain\}" Visibility="\{Binding showPopupExitPlain/);
  assert.match(XAML, /Margin="130,1388,0,0" Width="400" Height="120"[^>]*\n\s*Command="\{Binding events\.onEndMenu\}" Visibility="\{Binding showPopupExitArt/);
  assert.match(XAML, /Margin="550,1388,0,0" Width="400" Height="120"[^>]*\n\s*Command="\{Binding events\.onPlayAgain\}" Visibility="\{Binding showPopupExitArt/);
  assert.equal((XAML.match(/Text="Main menu" FontSize="48"/g) ?? []).length, 2);
  assert.equal((XAML.match(/Text="New run" FontSize="48"/g) ?? []).length, 2);
  // the banner layout is its own popup grid inside the scrim, gated by showPopupExitArt, banner bound to popupExitBanner
  const art = XAML.indexOf('<Grid Width="1080" Height="2340" Visibility="{Binding showPopupExitArt, Converter={StaticResource BoolToVis}}">');
  assert.ok(art > scrim && art < plainMenu, "banner popup grid is inside the scrim button");
  assert.match(XAML.slice(art, art + 900), /Source="\{Binding popupExitBanner\}"/);
  assert.equal((XAML.match(/Binding popupExitBanner\}/g) ?? []).length, 1);
  // view model: declared and assigned, exactly one layout on while showPopupExit
  for (const f of ['showPopupExitArt', 'showPopupExitPlain']) assert.match(HUD, new RegExp(`public ${f}: boolean = false;`));
  assert.match(HUD, /public popupExitBanner: Maybe<TextureAsset> = null;/);
  assert.match(HUD, /const exitBanner = exitPop && heroArt === null \? dcTexture\('end_lose'\) : null;/);
  assert.match(HUD, /vm\.popupExitBanner = exitBanner;/);
  assert.match(HUD, /vm\.showPopupExitArt = exitBanner !== null;/);
  assert.match(HUD, /vm\.showPopupExitPlain = exitPop && exitBanner === null;/);
  assert.equal((XAML.match(/showPopupExit/g) ?? []).length, 7, 'comments plus the bindings');
  assert.equal((XAML.match(/Opacity=/g) ?? []).length, 170);
  assert.equal((XAML.match(/<Trigger/g) ?? []).length, 7);
  assert.equal((XAML.match(/<b:EventTrigger /g) ?? []).length, 2);
});

test('end panels: match-end and run-end each have a banner and a plain layout; banners bound, declared, assigned; texture keys exist', () => {
  const grab = (flag) => {
    const start = XAML.indexOf(`<Grid Visibility="{Binding ${flag}, Converter={StaticResource BoolToVis}}">`);
    assert.ok(start >= 0, `${flag} layout exists`);
    assert.equal(XAML.split(`Binding ${flag},`).length - 1, 1, `${flag} gates exactly one block`);
    return XAML.slice(start, XAML.indexOf('\n        </Grid>', start));
  };
  for (const [plainFlag, artFlag, banner] of [['endPlainShow', 'endArtShow', 'endBanner'], ['runEndPlainShow', 'runEndArtShow', 'runEndBanner']]) {
    const plain = grab(plainFlag);
    const art = grab(artFlag);
    assert.ok(!plain.includes(`Binding ${banner}}`), `${plainFlag} layout has no banner`);
    assert.match(art, new RegExp(`<Image [^>]*Source="\\{Binding ${banner}\\}"`));
    for (const block of [plain, art]) {
      assert.equal((block.match(/events\.onPlayAgain/g) ?? []).length, 1);
      assert.equal((block.match(/events\.onEndMenu/g) ?? []).length, 1);
    }
    assert.match(HUD, new RegExp(`public ${banner}: Maybe<TextureAsset> = null;`));
    assert.match(HUD, new RegExp(`public ${artFlag}: boolean = false;`));
    assert.match(HUD, new RegExp(`public ${plainFlag}: boolean = false;`));
    assert.match(HUD, new RegExp(`vm\\.${banner} = ${banner === 'endBanner' ? 'endBanner' : 'runBanner'};`));
    assert.match(HUD, new RegExp(`vm\\.${artFlag} = \\w+ !== null;`));
    assert.match(HUD, new RegExp(`vm\\.${plainFlag} = \\w+ === null;`));
  }
  // which key is picked when
  assert.match(HUD, /const runBanner = dcTexture\(run\.status === 'won' \? 'run_cleared' : 'run_lost'\);/);
  assert.match(HUD, /const endBanner = dcTexture\(result\.humanWon \? 'end_win' : 'end_lose'\);/);
  const assets = read('scripts/DcAssets.ts');
  for (const k of ['end_win', 'end_lose', 'run_cleared', 'run_lost']) assert.match(assets, new RegExp(`\\b${k}\\s*:\\s*new TextureAsset`), `${k} in DC_TEXTURES`);
});
