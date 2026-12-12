// Shared by the lesson tests: the HUD's card handling, ported. A waiting card is shown, then dismissed with ackCard (an event beat's
// card then goes through advanceOnPopup(false), which reports the lesson's end exactly once). Not a test file.

/**
 * Dismisses every card that waits right now. Returns the beat ids shown (in order) and whether the lesson just ended
 * (advanceOnPopup returned true).
 */
export function dismissCards(lesson, game) {
  const shown = [];
  let ended = false;
  for (let i = 0; i < 4; i++) {
    const v = lesson.view(false, game);
    if (v.card === null) break;
    shown.push(v.id);
    lesson.ackCard();
    if (lesson.advanceOnPopup(false)) ended = true;
  }
  return { shown, ended };
}

/** Feeds the events of a step (observe), then raises the event cards (advanceOnPopup(false)) and dismisses all cards. */
export function observeAndRead(lesson, game, events) {
  lesson.observe(events.map((m) => m.event));
  lesson.advanceOnPopup(false);
  return dismissCards(lesson, game);
}
