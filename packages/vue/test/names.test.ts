import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { ASK_AGAIN_SECONDS, ASK_AGAIN_TIMES, usePersonName } from "../src/index.js";
import { FakeServer } from "./fake-server.js";
import { mount, mountAll, settle } from "./mount.js";

afterEach(() => {
  vi.useRealTimers();
});

/** The IDs asked for in each people/cards call. */
function cardCalls(server: FakeServer): string[][] {
  return server.to("/api/v0/people/cards").map((request) => (request.query.get("ids") ?? "").split(","));
}

describe("usePersonName", () => {
  it("asks for every name shown in one tick in one call, each ID once", async () => {
    const server = new FakeServer();
    server.people.set("bob", "Bob");
    const { results } = mountAll([() => usePersonName("alice"), () => usePersonName("bob"), () => usePersonName("alice")], { server });
    await settle();
    expect(cardCalls(server)).toEqual([["alice", "bob"]]);
    expect(results.map((result) => result.name.value)).toEqual(["Alice", "Bob", "Alice"]);
    expect(results.every((result) => result.known.value)).toBe(true);
  });

  it("keeps names for the app: a later component asks nothing for a known one", async () => {
    const server = new FakeServer();
    const { results, shown } = mountAll([() => usePersonName("alice"), () => usePersonName("alice")], { server });
    shown.value = [true, false];
    await settle();
    shown.value = [true, true];
    await settle();
    expect(cardCalls(server)).toHaveLength(1);
    expect(results[1]?.name.value).toBe("Alice");
  });

  it("splits more than 100 IDs asked at once, and each is asked once", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.integer({ min: 0, max: 400 }), { minLength: 1, maxLength: 260 }), async (numbers) => {
        const server = new FakeServer();
        const ids = numbers.map((n) => `p${n}`);
        for (const id of ids) server.people.set(id, `Name ${id}`);
        const mounted = mountAll(ids.map((id) => () => usePersonName(id)), { server });
        await settle();
        const calls = cardCalls(server);
        const distinct = new Set(ids);
        expect(calls).toHaveLength(Math.ceil(distinct.size / 100));
        expect(calls.flat().sort()).toEqual([...distinct].sort());
        expect(mounted.results.every((result, index) => result.name.value === `Name ${ids[index]}`)).toBe(true);
        mounted.unmount();
      }),
      { numRuns: 20 },
    );
  });

  it("follows an ID that changes", async () => {
    const server = new FakeServer();
    server.people.set("bob", "Bob");
    const id = ref<string | null>("alice");
    const { result } = mount(() => usePersonName(id), { server });
    await settle();
    expect(result.name.value).toBe("Alice");
    id.value = "bob";
    await settle();
    expect(result.name.value).toBe("Bob");
    id.value = null;
    await settle();
    expect(result.name.value).toBeNull();
    expect(result.known.value).toBe(false);
    expect(cardCalls(server)).toEqual([["alice"], ["bob"]]);
  });

  it("never asks for everyone (*) or an empty ID", async () => {
    const { results, server } = mountAll([() => usePersonName("*"), () => usePersonName("")]);
    await settle();
    expect(cardCalls(server)).toEqual([]);
    expect(results[0]?.known.value).toBe(false);
  });

  it("says which name is the person signed in", async () => {
    const server = new FakeServer();
    server.people.set("bob", "Bob");
    const { results } = mountAll([() => usePersonName("alice"), () => usePersonName("bob")], { server });
    await settle();
    expect(results.map((result) => result.isYou.value)).toEqual([true, false]);
  });

  it(`asks again for an unknown or unnamed person every ${ASK_AGAIN_SECONDS} s while shown, ${ASK_AGAIN_TIMES} times, and shows the name when it comes`, async () => {
    vi.useFakeTimers();
    const server = new FakeServer();
    server.people.set("carol", null);
    const { results } = mountAll([() => usePersonName("dave"), () => usePersonName("carol")], { server });
    await settle();
    expect(results[0]?.known.value).toBe(false);
    expect(results[1]?.known.value).toBe(true);
    expect(results[1]?.name.value).toBeNull();
    await vi.advanceTimersByTimeAsync(ASK_AGAIN_SECONDS * 1000);
    expect(cardCalls(server).flat().sort()).toEqual(["carol", "carol", "dave", "dave"]);
    server.people.set("dave", "Dave");
    await vi.advanceTimersByTimeAsync(ASK_AGAIN_SECONDS * 1000);
    expect(results[0]?.name.value).toBe("Dave");
    // Dave is done; Carol still has no name, and is asked until the times run out.
    await vi.advanceTimersByTimeAsync(10 * ASK_AGAIN_SECONDS * 1000);
    const calls = cardCalls(server);
    // At the start, at 60 s (still unknown) and at 120 s, when the name had come.
    expect(calls.filter((ids) => ids.includes("dave"))).toHaveLength(3);
    expect(calls.filter((ids) => ids.includes("carol"))).toHaveLength(1 + ASK_AGAIN_TIMES);
  });

  it("waits to ask again until something shows the name, and asks after a failed call", async () => {
    vi.useFakeTimers();
    const server = new FakeServer();
    server.interruptions.push({ ...FakeServer.error(500, "INTERNAL"), path: "/api/v0/people/cards" });
    const { results, shown } = mountAll([() => usePersonName("alice"), () => usePersonName("alice")], { server });
    await settle();
    expect(results[0]?.known.value).toBe(false);
    shown.value = [false, false];
    await settle();
    await vi.advanceTimersByTimeAsync(ASK_AGAIN_SECONDS * 1000);
    expect(cardCalls(server)).toHaveLength(1);
    shown.value = [false, true];
    await settle();
    expect(cardCalls(server)).toHaveLength(2);
    expect(results[1]?.name.value).toBe("Alice");
  });
});
