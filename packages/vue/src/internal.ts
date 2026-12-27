// What @cromdb/vue/components needs from the composables beyond the public
// API. It comes from the same built modules as the main entry, so there is
// one plugin and one injection key. For the components only: it may change
// in any release.

export { useCromDBContext, type CromDBContext, type ComponentSettings } from "./plugin.js";
export { copyValue, hasField, isPlainObject, leaves, putValue, sameValue, valueAt } from "./fields.js";
export { usePeopleNames, type PeopleNames } from "./names.js";
export { addComputedFields, addDefaultValue } from "./document.js";
