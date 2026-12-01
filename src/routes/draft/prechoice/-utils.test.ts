import { expect, test } from "vitest";
import { DEFAULT_SLICE_SETTINGS } from "~/draft/sliceSettings";
import { buildSliceGenerationConfig, isBanPhaseOn } from "./-utils";

const sliceConfig = (factionTierCompensation?: number) =>
  buildSliceGenerationConfig(
    "milty",
    {
      ...DEFAULT_SLICE_SETTINGS,
      milty: { ...DEFAULT_SLICE_SETTINGS.milty, factionTierCompensation },
    },
    false,
  );

test("the ban phase can't be combined with tier compensation", () => {
  expect(sliceConfig(1)?.factionTierCompensation).toBe(1);
  expect(isBanPhaseOn(true, sliceConfig(1))).toBe(false);
  expect(isBanPhaseOn(true, sliceConfig())).toBe(true);
  expect(isBanPhaseOn(false, sliceConfig())).toBe(false);
});
