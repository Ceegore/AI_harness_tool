import { describe, expect, it } from "vitest";
import { selectRemainingPhases } from "../../src/workflow/run.js";
import type { HarnessConfig } from "../../src/config/schema.js";
import type { ProjectMap } from "../../src/project/schema.js";

const map = { phases: [{ id: "one", order: 1 }, { id: "two", order: 2 }, { id: "three", order: 3 }] } as ProjectMap;
const config = (startPhase: string | null = null, stopAfterPhase: string | null = null): HarnessConfig => ({ run: { startPhase, stopAfterPhase, allowPartialRun: startPhase !== null || stopAfterPhase !== null } } as HarnessConfig);

describe("resumed phase selection", () => {
  it("continues only later phases in locked order", () => {
    expect(selectRemainingPhases(map, config(), "two").map((phase) => phase.id)).toEqual(["three"]);
  });

  it("stops at the configured partial-run boundary", () => {
    expect(selectRemainingPhases(map, config(null, "two"), "two")).toEqual([]);
  });

  it("rejects a persisted phase outside the configured range", () => {
    expect(() => selectRemainingPhases(map, config("two"), "one")).toThrow(/outside/);
  });
});
