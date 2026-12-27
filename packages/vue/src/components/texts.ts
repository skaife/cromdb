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
  "form.alreadyMade.title": { one: "{name} already made this change", other: "{name} already made these changes" },
  "form.alreadyMade.someone.title": { one: "Someone else already made this change", other: "Someone else already made these changes" },
  "form.alreadyMade.you.title": { one: "You already made this change in another tab or window", other: "You already made these changes in another tab or window" },
  "form.alreadyMade.text": "Nothing needed saving. The {thing} is shown as it is now.",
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
  "form.conflict.changed": "{name} changed this {thing} on another server at the same time.",
  "form.conflict.changed.someone": "Someone else changed this {thing} on another server at the same time.",
  "form.conflict.changed.you": "You also changed this {thing} on another server at the same time. That version isn't the one shown here.",
  "form.conflict.deleted": "{name} deleted this {thing} on another server at the same time.",
  "form.conflict.deleted.someone": "Someone else deleted this {thing} on another server at the same time.",
  "form.conflict.deleted.you": "You deleted this {thing} on another server at the same time.",
  "form.conflict.people": "{names} changed this {thing} on other servers at the same time.",
  "form.conflict.people.you": "You and {names} also changed this {thing} on other servers at the same time.",
  "form.conflict.versions": { one: "{count} other version of this {thing} was saved on another server at the same time.", other: "{count} other versions of this {thing} were saved on other servers at the same time." },
  "form.conflict.link": "Resolve the conflict",
  "form.conflict.see": "See the versions",
  "form.conflict.close": "Close",
  "form.meta.created": "Created by {creator} on {when}",
  "form.meta.saved": "Created by {creator} · Last saved by {saver} on {when}",
  "list.loading": "Loading",
  "list.failed": "This list couldn't be loaded",
  "list.retry": "Try again",
  "list.empty": "There's nothing here yet.",
  "list.group": "{label} ({count})",
  "list.previous": "Previous",
  "list.next": "Next",
  "list.page": "Page {page}",
  "list.pages": "Pages",
  "list.refreshed": "Updated {when}",
  "list.refresh": "Refresh",
  "list.checkFailed": "Couldn't check for changes. Last checked at {when}.",
  "list.checkFailed.never": "Couldn't check for changes.",
  "list.kept": "This {thing} is no longer in the list: it was deleted, changed elsewhere so it no longer belongs here, or you can no longer read it. Your unsaved changes are kept below.",
  "list.saveParentFirst": "Save the {thing} first to add items here.",
  "table.selectAll": { one: "Select the {count} row", other: "Select all {count} rows" },
  "table.selectRow": "Select {name}",
  "table.selected": { one: "{count} row selected", other: "{count} rows selected" },
  "table.noneSelected": "No rows selected",
  "table.inConflict": "In conflict",
  "resolver.title": "Resolve the conflict",
  "resolver.loading": "Loading the versions",
  "resolver.failed": "The versions couldn't be loaded",
  "resolver.notInConflict": "This {thing} is no longer in conflict. Someone resolved it, or you can no longer read it.",
  "resolver.intro": { one: "This {thing} has {count} version you can read.", other: "This {thing} has {count} versions you can read, shown below. The fields that differ are marked. Keep one, save new content, or delete the {thing}." },
  "resolver.introReadOnly": { one: "This {thing} has {count} version you can read.", other: "This {thing} has {count} versions you can read, shown below. The fields that differ are marked." },
  "resolver.readOnly": "Only someone who may change this {thing} can resolve it.",
  "resolver.unreadable": "Versions you can't read aren't shown.",
  "resolver.onlyOne": "Only one of its versions is one you can read, so you can't resolve it here. Someone who can read the others must resolve it.",
  "resolver.versions": "The versions, side by side",
  "resolver.versionsStacked": "The versions, one under the other",
  "resolver.field": "Field",
  "resolver.version": "Version {n}",
  "resolver.versionShown": "Version {n} (shown now)",
  "resolver.savedAt": "Saved",
  "resolver.savedBy": "By",
  "resolver.authorized": "Writer allowed",
  "resolver.authorizedYes": "Yes",
  "resolver.authorizedNo": "No: whoever saved it wasn't among its writers",
  "resolver.readers": "Readers",
  "resolver.writers": "Writers",
  "resolver.everyone": "Everyone with access",
  "resolver.deleted": "Deleted",
  "resolver.deletedYes": "This version deletes the {thing}",
  "resolver.deletedNo": "No",
  "resolver.noField": "(no field)",
  "resolver.emptyValue": "(empty)",
  "resolver.differs": "Differs",
  "resolver.keep": "Keep version {n}",
  "resolver.keepDeleted": "To keep this one, delete the {thing}.",
  "resolver.keepNotWriter": "Keeping this one would take away the right to change the {thing}.",
  "resolver.saveNew": "Save new content",
  "resolver.delete": "Delete the {thing}",
  "resolver.editor.title": "New content",
  "resolver.editor.from": "Start from",
  "resolver.editor.json": "JSON",
  "resolver.editor.date": "Date and time, as ISO 8601",
  "resolver.editor.badJson": "This isn't valid JSON.",
  "resolver.editor.badDate": "This isn't a date and time in ISO 8601 (2026-12-24T09:30:00.000Z).",
  "resolver.editor.fix": { one: "One field needs fixing first.", other: "{count} fields need fixing first." },
  "resolver.editor.access": "Readers and writers come from the version you start from.",
  "resolver.editor.save": "Save as the resolution",
  "resolver.editor.cancel": "Cancel",
  "resolver.confirm.keep.title": "Keep version {n}?",
  "resolver.confirm.keep.text": "It becomes the {thing}, on every server once the servers sync. The other versions are replaced by it.",
  "resolver.confirm.new.title": "Save this as the {thing}?",
  "resolver.confirm.new.text": "It replaces every version, on every server once the servers sync.",
  "resolver.confirm.new.confirm": "Save",
  "resolver.confirm.delete.title": "Delete this {thing}?",
  "resolver.confirm.delete.text": "That resolves the conflict by deleting the {thing}, on every server once the servers sync. Anything that belongs to it is kept.",
  "resolver.confirm.delete.confirm": "Delete",
  "resolver.stale": "The conflict changed since you opened it: another version arrived, or someone resolved it. It is shown as it is now; look again before choosing.",
  "resolver.resolveFailed": "The conflict wasn't resolved",
  "resolver.done": "The conflict is resolved.",
  "field.empty": "Not set",
  "field.edited": "Changed",
  "field.yourValue": "Your value: {value}",
  "field.restore": "Restore",
  "field.changeNotSaved": "This changed while you were looking at it, so your change wasn't saved. Check it and change it again if you still want to.",
  "field.changeRefused": "This can't be saved on its own while the {thing} has unsaved changes.",
  "field.changeFailed": "Your change wasn't saved. Try again.",
  "field.alreadyMade": "{name} already made this change.",
  "field.alreadyMade.someone": "Someone else already made this change.",
  "field.alreadyMade.you": "You already made this change in another tab or window.",
  "error.unreachable": "The server can't be reached. Check the connection and try again.",
  "error.notAllowed": "You may not change this {thing}.",
  "error.notAllowedDelete": "You may not delete this {thing}.",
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
