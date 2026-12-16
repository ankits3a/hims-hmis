/**
 * #1154 (spec item 9, D8) — THE WALKTHROUGH AND THE "?" HELP, AS DATA. Any module can use them: a module writes a
 * registry of these (Stores: `components/stores/stores-guide-data.ts`) and wraps its screens in `GuideFrame`.
 * Every string is an i18n KEY, so a registry is one list for both languages.
 */

/** One step: the element it spotlights, by `data-tour` id (the first one on the screen wins), and its words. */
export type TourStep = {
  id: string;
  /** `data-tour` ids, in order of preference. A step whose ids are all absent from the screen is skipped. */
  targets: readonly string[];
  /** A short mono tag above the title ("YOUR WORK"). */
  tag: string;
  title: string;
  /** One or two short lines in the screen's language. */
  body: string;
  /** One short line, drawn in the OTHER language under the body (the board: English, then the Hindi line). */
  short: string;
};

export type Tour = {
  /** The one-time notice that remembers it on the server (`@hmis/contracts` `ONE_TIME_NOTICES`). */
  notice: string;
  /** The side list's heading, with `{{n}}` for the number of steps in words ("The five steps for a storekeeper"). */
  label: string;
  /** Where its steps live: "Show me the walkthrough again" goes here when the screen in hand has none of them. */
  home: string;
  steps: readonly TourStep[];
};

/** One screen's help (the board's Receive aside): purpose, three steps, its words in both languages, a question. */
export type HelpEntry = {
  title: string;
  purpose: string;
  steps: readonly { lead: string; rest: string }[];
  /** Keys of words; each is drawn twice, English · Hindi, whatever the screen's language. */
  words: readonly string[];
  ask: string;
};
