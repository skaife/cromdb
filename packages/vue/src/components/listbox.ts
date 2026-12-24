// The keyboard and state of a combobox with a listbox popup (the WAI-ARIA
// combobox pattern, list autocomplete): typing filters the options; Down
// and Up open the list and move through it; Enter chooses; Esc closes;
// Home and End stay in the text, as in any text box. The option moved to
// is aria-activedescendant: the focus stays in the text box. CromComboBox
// and CromPersonField draw it.

import { computed, nextTick, ref, watch, type ComputedRef, type Ref } from "vue";

/** Scrolls the list so the option with this ID is in view (where the page can). */
export function scrollToOption(id: string): void {
  const option = document.getElementById(id);
  if (typeof option?.scrollIntoView === "function") option.scrollIntoView({ block: "nearest" });
}

/** An option in a list: its value and the text shown for it. */
export interface ListItem {
  readonly value: unknown;
  readonly label: string;
}

export interface Combobox {
  /** What is in the text box. */
  readonly text: Ref<string>;
  /** The list is open (and has options to show). */
  readonly expanded: ComputedRef<boolean>;
  /** The options shown: those whose text has what was typed. */
  readonly shown: ComputedRef<readonly ListItem[]>;
  /** The option moved to, as an index into shown; -1 for none. */
  readonly active: Ref<number>;
  /** The person typed: filters, and opens the list. */
  typed(text: string): void;
  /** Chooses the option at index in shown. */
  pick(index: number): void;
  /** Opens the list with every option. */
  open(): void;
  close(): void;
  keydown(event: KeyboardEvent): void;
}

export function useCombobox(options: {
  /** The ID of the option at an index in shown, to keep the one moved to in view. */
  readonly optionId: (index: number) => string;
  /** Every option. */
  readonly items: () => readonly ListItem[];
  /** The option's value is chosen now (marked, and moved to when the list opens). */
  readonly selected: (item: ListItem) => boolean;
  /** The person chose an option. */
  readonly choose: (item: ListItem) => void;
}): Combobox {
  const text = ref("");
  /** What was typed since the list opened; null: show every option. */
  const query = ref<string | null>(null);
  const isOpen = ref(false);
  const active = ref(-1);
  const shown = computed(() => {
    const all = options.items();
    const wanted = query.value?.trim().toLocaleLowerCase() ?? "";
    return wanted === "" ? all : all.filter((item) => item.label.toLocaleLowerCase().includes(wanted));
  });
  const expanded = computed(() => isOpen.value && shown.value.length > 0);
  watch(active, async (index) => {
    if (index < 0) return;
    await nextTick();
    scrollToOption(options.optionId(index));
  });

  function open(at: "selected" | "last" | "none" = "selected"): void {
    query.value = null;
    isOpen.value = true;
    const chosen = shown.value.findIndex(options.selected);
    active.value = at === "none" ? -1 : at === "last" ? shown.value.length - 1 : Math.max(chosen, 0);
  }
  function close(): void {
    isOpen.value = false;
    active.value = -1;
    query.value = null;
  }
  function typed(value: string): void {
    text.value = value;
    query.value = value;
    isOpen.value = true;
    active.value = -1;
  }
  function pick(index: number): void {
    const item = shown.value[index];
    if (item === undefined) return;
    close();
    options.choose(item);
  }
  function keydown(event: KeyboardEvent): void {
    const last = shown.value.length - 1;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        if (!expanded.value) open(event.altKey ? "none" : "selected");
        else if (!event.altKey) active.value = Math.min(active.value + 1, last);
        break;
      case "ArrowUp":
        event.preventDefault();
        if (!expanded.value) open("last");
        else if (event.altKey) close();
        else active.value = Math.max(active.value - 1, 0);
        break;
      case "Enter":
        // Chooses the option moved to; with none, Enter does what it does in the form (saves).
        if (expanded.value && active.value >= 0) {
          event.preventDefault();
          pick(active.value);
        }
        break;
      case "Escape":
        if (expanded.value) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
        break;
      case "Tab":
        close();
        break;
    }
  }
  return { text, expanded, shown, active, typed, pick, open: () => open(), close, keydown };
}
