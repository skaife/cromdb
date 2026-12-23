// Every text the components show, in English, by key: the list a
// translation starts from. A text is a template with placeholders in braces
// ("Created by {name}"), or one template per plural category, chosen by
// {count} through Intl.PluralRules. Values only ever fill placeholders: no
// text is glued together from pieces.
//
// An app replaces texts with createCromDB({ texts, translate }), and one
// component's with its texts prop. Looked up in that order: the
// component's texts, the app's texts, translate(), then English.

import type { CromText, CromTextParams } from "@cromdb/vue";

export const ENGLISH = {
  "action.edit": "Edit",
  "action.save": "Save",
  "action.cancel": "Cancel",
  "action.delete": "Delete",
  "dialog.cancel": "Cancel",
  "confirm.discard.title": "Discard your changes?",
  "confirm.discard.text": "Your changes to this {thing} will be lost.",
  "confirm.discard.confirm": "Discard",
  "confirm.discard.keep": "Keep editing",
  "confirm.delete.title": "Delete this {thing}?",
  "confirm.delete.text": "It will be deleted for everyone who can read it.",
  "confirm.delete.confirm": "Delete",
  "form.loading": "Loading",
  "form.new.title": "New {thing}",
  "form.openFailed.title": "This {thing} couldn't be opened",
  "form.saveFailed.title": "Your changes weren't saved",
  "form.deleteFailed.title": "This {thing} wasn't deleted",
  "form.meta.created": "Created by {creator} on {when}",
  "form.meta.saved": "Created by {creator} · Last saved by {saver} on {when}",
  "field.empty": "Not set",
  "field.edited": "Changed",
  "field.yourValue": "Your value: {value}",
  "field.restore": "Restore",
  "select.none": "Not set",
  "person.unknown": "Someone not known yet",
  "session.checking": "Checking who is signed in",
  "session.signIn": "Sign in",
  "session.signOut": "Sign out",
  "session.ended": "Session ended",
  "session.signInAgain": "Sign in again",
  "session.crossSite": "This app can't reach CromDB from where it is served.",
} as const satisfies Record<string, CromText>;

/** The key of a built-in text. */
export type TextKey = keyof typeof ENGLISH;

/** A component's texts prop: any built-in text, by key. */
export type TextsProp = Readonly<Partial<Record<TextKey, CromText>>>;

/** The placeholders in a template: "{name} saved" has name. */
export function placeholders(template: string): string[] {
  return [...template.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)].map((match) => match[1] as string);
}

/** Every template of a text: the one, or one per plural category. */
export function templates(text: CromText): string[] {
  return typeof text === "string" ? [text] : Object.values(text).filter((value): value is string => typeof value === "string");
}

const pluralRules = new Map<string, Intl.PluralRules>();

function plural(locale: string, count: number): Intl.LDMLPluralRule {
  let rules = pluralRules.get(locale);
  if (rules === undefined) {
    rules = new Intl.PluralRules(locale);
    pluralRules.set(locale, rules);
  }
  return rules.select(count);
}

/**
 * Fills a text's placeholders. A plural text picks its template by
 * params.count (other when there is no count, or no template for the
 * category). Numbers are written in the locale's way. A placeholder with no
 * value is left empty. Values are put in as they are: braces in a value are
 * not placeholders.
 */
export function formatText(text: CromText, params: CromTextParams, locale: string): string {
  let template: string;
  if (typeof text === "string") template = text;
  else {
    const count = params["count"];
    const category = typeof count === "number" ? plural(locale, count) : "other";
    template = text[category] ?? text.other;
  }
  return template.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (_match, name: string) => {
    const value = params[name];
    if (value === undefined) return "";
    return typeof value === "number" ? new Intl.NumberFormat(locale).format(value) : value;
  });
}
