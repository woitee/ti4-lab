import { expect, test } from "vitest";
import { buildInitialDraft } from "~/draft/buildInitialDraft";
import { draftConfig } from "~/draft/draftConfig";
import {
  DEFAULT_SLICE_SETTINGS,
  type SliceSettingsFormatType,
} from "~/draft/sliceSettings";
import { takeSliceSearchFailure } from "~/draft/common/sliceSearch";
import { sliceValueOffsets } from "~/draft/tierCompensation";
import { buildSliceGenerationConfig } from "~/routes/draft/prechoice/-utils";
import { calculateSliceValue, draftSliceValueConfig } from "~/stats";
import type { DraftSettings, Player } from "~/types";
import { DEFAULT_FACTION_TIERS } from "~/utils/factionTiers";
import { systemIdsInSlice } from "~/utils/slice";
import { systemsFromIds } from "~/utils/system";

const RUNS = 20;
const players: Player[] = Array.from({ length: 6 }, (_, id) => ({ id, name: "" }));

/** A typical range per format, about a point wide. */
const RANGES: Record<SliceSettingsFormatType, [number, number]> = {
  milty: [9.75, 10.75],
  miltyeq: [7, 8],
  heisen: [6, 7],
};

function compensatedSettings(format: SliceSettingsFormatType): DraftSettings {
  const [minSliceValue, maxSliceValue] = RANGES[format];
  const sliceSettings = {
    ...DEFAULT_SLICE_SETTINGS,
    [format]: {
      ...DEFAULT_SLICE_SETTINGS[format],
      minSliceValue,
      maxSliceValue,
      factionTierCompensation: 1,
    },
  };
  return {
    type: format,
    factionGameSets: ["base", "pok", "te"],
    tileGameSets: ["base", "pok", "te"],
    draftSpeaker: false,
    allowHomePlanetSearch: false,
    allowEmptyTiles: false,
    numFactions: 9,
    numSlices: 7,
    randomizeMap: true,
    randomizeSlices: true,
    sliceGenerationConfig: buildSliceGenerationConfig(format, sliceSettings, false),
    factionTierSnapshot: DEFAULT_FACTION_TIERS,
  };
}

test.each(["milty", "miltyeq", "heisen"] as const)(
  "%s slices follow the factions' tiers",
  (format) => {
    const settings = compensatedSettings(format);
    const [min, max] = RANGES[format];
    const valueConfig = draftSliceValueConfig(
      draftConfig[format],
      settings.sliceGenerationConfig?.sliceValueModifiers,
    );
    let hits = 0;
    for (let run = 0; run < RUNS; run++) {
      takeSliceSearchFailure();
      const draft = buildInitialDraft(settings, players);
      if (!draft) continue;
      const offsets = sliceValueOffsets({
        factions: draft.availableFactions,
        tiers: DEFAULT_FACTION_TIERS,
        playerCount: players.length,
        sliceCount: settings.numSlices,
        valuePerTier: 1,
      });
      const values = draft.slices
        .map((slice) =>
          calculateSliceValue(systemsFromIds(systemIdsInSlice(slice)), valueConfig),
        )
        .sort((a, b) => a - b);
      // Ranges are equal-width and sorted, so sorted values match sorted ranges.
      const inRange = values.every(
        (v, i) => v >= min + offsets[i] - 1e-9 && v <= max + offsets[i] + 1e-9,
      );
      if (inRange) hits++;
    }
    console.log(`${format}: ${hits}/${RUNS} drafts with every slice on its tier target`);
    expect(hits).toBeGreaterThanOrEqual(RUNS * 0.75);
  },
  120_000,
);
