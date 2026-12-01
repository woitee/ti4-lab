// "Compensate slices for faction tiers": the configured slice value range is
// the target for a B-tier faction; each tier step better moves a slice's
// range down by X, each step worse moves it up. The best faction gets the
// weakest slice.
import type { DraftSettings, FactionId } from "~/types";
import { TIERS, type FactionTierList } from "~/utils/factionTiers";
import type { SliceGenerationConfig } from "./types";

const B_INDEX = TIERS.indexOf("B");

/** Tier steps from B (negative = better). Unranked factions count as B. */
function stepsFromB(factionId: FactionId, tiers: FactionTierList) {
  const tier = tiers[factionId];
  return tier ? TIERS.indexOf(tier) - B_INDEX : 0;
}

/**
 * How far each slice's value range moves, lowest first. Only the best
 * `playerCount` factions count (the rest are assumed never picked); spare
 * slices get the lowest shift, like the weakest compensated slice.
 */
export function sliceValueOffsets({
  factions,
  tiers,
  playerCount,
  sliceCount,
  valuePerTier,
}: {
  factions: FactionId[];
  tiers: FactionTierList;
  playerCount: number;
  sliceCount: number;
  valuePerTier: number;
}): number[] {
  const offsets = factions
    .map((id) => stepsFromB(id, tiers) * valuePerTier)
    .sort((a, b) => a - b)
    .slice(0, playerCount);
  const spare = Array<number>(Math.max(0, sliceCount - offsets.length)).fill(
    offsets[0] ?? 0,
  );
  return [...spare, ...offsets];
}

/** The slice config with the shift of each slice for these factions. */
export function compensatedSliceConfig(
  settings: DraftSettings,
  factions: FactionId[],
  playerCount: number,
  sliceCount: number,
): SliceGenerationConfig | undefined {
  const config = settings.sliceGenerationConfig;
  const valuePerTier = config?.factionTierCompensation;
  if (!valuePerTier) return config;
  if (!settings.factionTierSnapshot) {
    throw new Error("Tier compensation needs the draft's tier list snapshot");
  }
  return {
    ...config,
    sliceValueOffsets: sliceValueOffsets({
      factions,
      tiers: settings.factionTierSnapshot,
      playerCount,
      sliceCount,
      valuePerTier,
    }),
  };
}

/** For drafts whose slices aren't generated for their factions. */
export function withoutTierCompensation(settings: DraftSettings): DraftSettings {
  if (!settings.sliceGenerationConfig?.factionTierCompensation) return settings;
  return {
    ...settings,
    sliceGenerationConfig: {
      ...settings.sliceGenerationConfig,
      factionTierCompensation: undefined,
    },
  };
}
