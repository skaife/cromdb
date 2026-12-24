// What the fields that hold a list share.

import { sameValue } from "@cromdb/vue/internal";
import type { ListItem } from "./listbox.js";

/** A field's value as a list: [] for nothing, one value for a value that isn't a list. */
export function chosenList(value: unknown): unknown[] {
  if (Array.isArray(value)) return [...(value as unknown[])];
  return value === null || value === undefined || value === "" ? [] : [value];
}

/** Chosen values in the options' order, each once; values the options don't hold after them, as they were. */
export function inOptionsOrder(chosen: readonly unknown[], items: readonly ListItem[]): unknown[] {
  const known = items.filter((item) => chosen.some((value) => sameValue(value, item.value))).map((item) => item.value);
  const others: unknown[] = [];
  for (const value of chosen) {
    if (!items.some((item) => sameValue(item.value, value)) && !others.some((other) => sameValue(other, value))) others.push(value);
  }
  return [...known, ...others];
}
