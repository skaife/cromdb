import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

// A date outside the current year is shown with its year, and the tests'
// dates are in 2026. Only the date is set: timers run as usual.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-15T12:00:00Z") });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
