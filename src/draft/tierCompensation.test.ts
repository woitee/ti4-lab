import { describe, expect, it } from "vitest";
import type { DraftSettings, FactionId } from "~/types";
import { DEFAULT_FACTION_TIERS, type FactionTierList } from "~/utils/factionTiers";
import {
  compensatedSliceConfig,
  sliceValueOffsets,
  withoutTierCompensation,
} from "./tierCompensation";

const tiers: FactionTierList = {
  yssaril: "S+",
  sol: "S",
  hacan: "A",
  naalu: "B",
  yin: "C",
  winnu: "D",
  argent: "F",
  firmament: "F-",
};

const offsets = (
  factions: FactionId[],
  playerCount = factions.length,
  sliceCount = playerCount,
  valuePerTier = 1,
) => sliceValueOffsets({ factions, tiers, playerCount, sliceCount, valuePerTier });

describe("sliceValueOffsets", () => {
  it("anchors at B and moves one X per tier step, S+ to F-", () => {
    expect(
      offsets(["firmament", "argent", "winnu", "yin", "naalu", "hacan", "sol", "yssaril"]),
    ).toEqual([-3, -2, -1, 0, 1, 2, 3, 4]);
  });

  it("counts gaps by tier distance and gives equal tiers equal targets", () => {
    expect(offsets(["sol", "naalu"])).toEqual([-2, 0]);
    expect(offsets(["hacan", "hacan" as FactionId, "yin"])).toEqual([-1, -1, 1]);
  });

  it("scales with X", () => {
    expect(offsets(["sol", "yin"], 2, 2, 0.5)).toEqual([-1, 0.5]);
  });

  it("counts unranked factions as B", () => {
    expect(offsets(["sol", "crimson"])).toEqual([-2, 0]);
  });

  it("counts only the best #players factions", () => {
    // Firmament and Argent are assumed never picked.
    expect(offsets(["firmament", "sol", "argent", "naalu"], 2)).toEqual([-2, 0]);
  });

  it("gives spare slices the weakest compensated slice's shift", () => {
    expect(offsets(["sol", "naalu", "yin"], 3, 5)).toEqual([-2, -2, -2, 0, 1]);
  });
});

const settings = (config: DraftSettings["sliceGenerationConfig"]) =>
  ({
    type: "milty",
    factionGameSets: ["base", "pok"],
    tileGameSets: ["base", "pok"],
    draftSpeaker: false,
    allowHomePlanetSearch: false,
    allowEmptyTiles: false,
    numFactions: 2,
    numSlices: 2,
    randomizeMap: false,
    randomizeSlices: true,
    sliceGenerationConfig: config,
  }) satisfies DraftSettings;

describe("compensatedSliceConfig", () => {
  it("leaves the config alone without compensation", () => {
    const config = { minSliceValue: 9 };
    expect(compensatedSliceConfig(settings(config), ["sol"], 1, 1)).toBe(config);
  });

  it("uses the draft's tier snapshot, not the live list", () => {
    const config = compensatedSliceConfig(
      {
        ...settings({ factionTierCompensation: 1 }),
        factionTierSnapshot: { sol: "C" },
      },
      ["sol", "naalu"],
      2,
      2,
    );
    expect(DEFAULT_FACTION_TIERS.sol).toBe("S");
    expect(config?.sliceValueOffsets).toEqual([0, 1]);
  });

  it("needs a snapshot", () => {
    expect(() =>
      compensatedSliceConfig(settings({ factionTierCompensation: 1 }), ["sol"], 1, 1),
    ).toThrow();
  });
});

it("withoutTierCompensation drops only the compensation", () => {
  const result = withoutTierCompensation(
    settings({ factionTierCompensation: 1, minSliceValue: 9 }),
  );
  expect(result.sliceGenerationConfig).toEqual({ minSliceValue: 9 });
});

it("puts Firmament/Obsidian in F- by default", () => {
  expect(DEFAULT_FACTION_TIERS.firmament).toBe("F-");
});
