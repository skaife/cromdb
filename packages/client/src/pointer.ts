// JSON Pointers (RFC 6901) into a document's content, such as "/due" or
// "/items/0/shippedAt": how the server names datetime fields (fieldTypes),
// and how the Vue composables name the fields of a document.

/** One key as a pointer segment: "~" as "~0", "/" as "~1". */
export function escapeSegment(segment: string): string {
  return segment.replaceAll("~", "~0").replaceAll("/", "~1");
}

/** A pointer's keys, unescaped. "" is the content itself, []. */
export function parsePointer(pointer: string): string[] {
  if (pointer === "") return [];
  if (!pointer.startsWith("/")) throw new TypeError(`${JSON.stringify(pointer)} is not a JSON Pointer: it must start with "/"`);
  return pointer
    .slice(1)
    .split("/")
    .map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/** The pointer for these keys. */
export function joinPointer(keys: readonly string[]): string {
  return keys.map((key) => `/${escapeSegment(key)}`).join("");
}
