// The two-server scenario (two-servers-scenario.ts) against the fake login
// provider, on every OS the tests run on. The keycloak job runs it against
// real Keycloak.

import { fakeHarness } from "./harness.js";
import { twoServerScenario } from "./two-servers-scenario.js";

twoServerScenario(() => fakeHarness());
