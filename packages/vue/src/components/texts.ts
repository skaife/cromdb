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
  "form.deleteFailed.stale": "Someone saved it after you opened it. The newer version is shown now; delete it again if you still want to.",
  "form.stale.title": "{name} saved this {thing} first",
  "form.stale.text": "{name}'s version is in the form now. Each field you changed shows your value; restore what you want to keep, then save.",
  "form.stale.someone.title": "Someone else saved this {thing} first",
  "form.stale.someone.text": "The newer version is in the form now. Each field you changed shows your value; restore what you want to keep, then save.",
  "form.stale.you.title": "You saved this {thing} in another tab or window first",
  "form.stale.you.text": "That version is in the form now. Each field you changed here shows your value; restore what you want to keep, then save.",
  "form.stale.done": "Done reviewing",
  "form.gone.title": "This {thing} was deleted",
  "form.gone.text": "It was deleted while you were editing, or you can no longer read it. Your version is below, so nothing you typed is lost.",
  "form.gone.empty": "It was deleted, or you can no longer read it.",
  "form.gone.noCreate": "You can't save it as a new {thing} here.",
  "form.gone.saveAsNew": "Save as a new {thing}",
  "form.gone.discard": "Discard",
  "form.parentGone.text": "The document it belonged to was deleted too, or you can no longer read it.",
  "form.parentGone.keep": "The document it belonged to was deleted too, or you can no longer read it, so it can't be saved as a new {thing}.",
  "form.parentGone.saveOnItsOwn": "Save as a new {thing} on its own",
  "form.session.title": "Your session ended",
  "form.session.text": "Sign in again to keep working.",
  "form.session.kept": "Sign in again to keep working. Your unsaved changes are kept in this tab and come back after you sign in.",
  "form.session.notKept": "Sign in again to keep working. Your unsaved changes can't be kept in this tab while you sign in.",
  "form.restored.title": "Unsaved changes restored",
  "form.restored.text": "You were editing this {thing} before the page reloaded. Your changes are back in the form.",
  "form.restored.discard": "Discard changes",
  "form.conflict.title": "This {thing} is in conflict",
  "form.conflict.text": "Different versions of it were saved on different servers at the same time.",
  "form.conflict.noLink": "Different versions of it were saved on different servers at the same time. Someone who may resolve conflicts can choose the version to keep.",
  "form.conflict.link": "Resolve the conflict",
  "form.meta.created": "Created by {creator} on {when}",
  "form.meta.saved": "Created by {creator} · Last saved by {saver} on {when}",
  "field.empty": "Not set",
  "field.edited": "Changed",
  "field.yourValue": "Your value: {value}",
  "field.restore": "Restore",
  "field.changeNotSaved": "This changed while you were looking at it, so your change wasn't saved. Check it and change it again if you still want to.",
  "field.changeRefused": "This can't be saved on its own while the {thing} has unsaved changes.",
  "field.changeFailed": "Your change wasn't saved. Try again.",
  "field.yes": "Yes",
  "field.no": "No",
  "select.none": "Not set",
  "tags.remove": "Remove {value}",
  "tags.added": "{value} added",
  "tags.removed": "{value} removed",
  "tags.instructions": "Type a value and press Enter to add it. Backspace removes the last one.",
  "person.unknown": "Someone not known yet",
  "person.signedIn": "{name} (signed in)",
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
