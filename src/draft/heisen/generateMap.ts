import { mapStringOrder } from "~/data/mapStringOrder";
import { shuffle, weightedChoice } from "../helpers/randomization";
import { systemData } from "~/data/systemData";
import {
  ChoosableTier,
  SliceChoice,
  SliceGenerationConfig,
  TieredSlice,
} from "../types";
import { calculateTier, getTieredSystems } from "../tieredSystems";
import { countedWormholes } from "../helpers/sliceGeneration";
import {
  limitsFromConfig,
  recordSliceSearchFailure,
  searchSlices,
  SLICE_SEARCH_TIME_LIMIT_MS,
  SliceLimits,
  SliceSearchFailure,
  sliceMeetsLimits,
} from "../common/sliceSearch";
import { PlanetTrait, SystemId, DraftSettings, Map as GameMap } from "~/types";
import { generateEmptyMap } from "~/utils/map";
import { draftConfig } from "../draftConfig";
import { calculateMapStats } from "~/utils/mapStats";
import { axialDistance } from "~/utils/hexCoordinates";
import {
  ANOMALY_RULES,
  areSystemsCompatibleAdjacent,
} from "~/mapgen/utils/mapLegality";
import {
  calculateSliceValue,
  compactSliceSlots,
  CORE_SLICE_VALUE_CONFIG,
  SliceValueModifiers,
} from "~/stats";
import {
  getAdjacentPositions,
  hasAdjacentAnomalies,
} from "../common/sliceGenerator";

const MAP_WORMHOLES = [
  { weight: 1, value: { numAlphas: 3, numBetas: 3 } },
  { weight: 1, value: { numAlphas: 3, numBetas: 2 } },
  { weight: 1, value: { numAlphas: 2, numBetas: 3 } },
  { weight: 1, value: { numAlphas: 3, numBetas: 1 } },
  { weight: 1, value: { numAlphas: 1, numBetas: 3 } },
  { weight: 1, value: { numAlphas: 2, numBetas: 2 } },
  { weight: 1, value: { numAlphas: 3, numBetas: 0 } },
  { weight: 1, value: { numAlphas: 0, numBetas: 3 } },
  { weight: 1, value: { numAlphas: 2, numBetas: 1 } },
  { weight: 1, value: { numAlphas: 1, numBetas: 2 } },
  { weight: 1, value: { numAlphas: 2, numBetas: 0 } },
  { weight: 1, value: { numAlphas: 0, numBetas: 2 } },
  { weight: 1, value: { numAlphas: 1, numBetas: 1 } },
  { weight: 1, value: { numAlphas: 0, numBetas: 1 } },
  { weight: 1, value: { numAlphas: 1, numBetas: 0 } },
  { weight: 1, value: { numAlphas: 0, numBetas: 0 } },
];

const MAP_LEGENDARIES = [
  { weight: 1, value: 0 },
  { weight: 1, value: 1 },
  { weight: 1, value: 2 },
];

const ALL_WORMHOLES = [
  { weight: 1, value: { numAlphas: 3, numBetas: 2 } },
  { weight: 1, value: { numAlphas: 2, numBetas: 3 } },
  { weight: 1, value: { numAlphas: 3, numBetas: 3 } },
];

const ALL_LEGENDARIES = [
  { weight: 1, value: 1 },
  { weight: 2, value: 2 },
];

const SLICE_CHOICES: SliceChoice[] = [
  { weight: 1, value: ["red", "high", "high"] },
  { weight: 1, value: ["red", "high", "med"] },
  { weight: 1, value: ["red", "med", "med"] },
  { weight: 1, value: ["red", "med", "low"] },
  { weight: 1, value: ["red", "low", "low"] },
  { weight: 1, value: ["red", "low", "high"] },
];

// NOTE: These indices are 0-based positions in the mapStringOrder array
// Define core slices - the slices adjacent to Mecatol Rex (index 0)
// Each index corresponds to a seat (Seat 0 = CORE_SLICES[0], etc.)
export const CORE_SLICES = [
  [1, 18, 8], // 12 o'clock core
  [2, 10, 8], // 2 o'clock core
  [3, 12, 10], // 4 o'clock core
  [4, 14, 12], // 6 o'clock core
  [5, 16, 14], // 8 o'clock core
  [6, 16, 18], // 10 o'clock core
];

// Define the optimal value range for core slices
const CORE_SLICE_MIN_OPTIMAL = 3; // Minimum optimal value for a core slice
const CORE_SLICE_MAX_OPTIMAL = 8; // Maximum optimal value for a core slice
const CORE_SLICE_MAX_BALANCE = 6; // Maximum difference between best and worst core slice
const MIN_RED_TILES = 11; // Minimum red tiles on the map
/** Safety cap on map attempts, on top of the time limit. */
const MAX_ATTEMPTS = 5000;

/**
 * Generates a Nucleus map and slices. Player slices come from the slice
 * search; the rest of the map is retried until it passes the balance checks,
 * within SLICE_SEARCH_TIME_LIMIT_MS. Never returns slices outside the
 * settings: on failure it returns undefined (the reason is recorded, see
 * takeSliceSearchFailure), or with allowClosestSlices the closest attempt,
 * flagged valid: false.
 */
export function generateMap(settings: DraftSettings, systemPool: SystemId[]) {
  const allowClosest = !!settings.sliceGenerationConfig?.allowClosestSlices;
  const deadline = performance.now() + SLICE_SEARCH_TIME_LIMIT_MS;
  for (let attempts = 0; ; attempts++) {
    const remaining = Math.max(0, deadline - performance.now());
    const result = tryGenerateMap(settings, systemPool, remaining);
    if (result.valid && result.slices) {
      return { map: result.map, slices: result.slices, valid: true };
    }
    const outOfTime = performance.now() >= deadline || attempts >= MAX_ATTEMPTS;
    if (result.slicesFailure || outOfTime) {
      recordSliceSearchFailure(
        result.slicesFailure ?? {
          sliceCount: settings.numSlices,
          limits: {},
          problems: ["the map around the slices couldn't be balanced"],
        },
      );
      return allowClosest && result.slices
        ? { map: result.map, slices: result.slices, valid: false }
        : undefined;
    }
  }
}

/** Per-slice limits for Nucleus player slices, with its defaults. */
function nucleusSliceLimits(config: SliceGenerationConfig | undefined): SliceLimits {
  return limitsFromConfig(config ?? {}, {
    minValue: config?.minSliceValue ?? 4,
    maxValue: config?.maxSliceValue ?? 10,
    minPlanets: config?.minPlanets ?? 2,
    maxPlanets: config?.maxPlanets ?? 5,
  });
}

type Attempt = {
  map: GameMap;
  slices: SystemId[][] | undefined;
  valid: boolean;
  /** Set when no player slices meet the settings. */
  slicesFailure?: SliceSearchFailure;
};

/**
 * One generation attempt: player slices within `timeLimitMs`, then the map.
 * valid is false when the slices or the map balance checks fail.
 */
function tryGenerateMap(
  settings: DraftSettings,
  systemPool: SystemId[],
  timeLimitMs: number,
): Attempt {
  const sliceCount = settings.numSlices;
  const config = draftConfig[settings.type];
  const sliceGenConfig = settings.sliceGenerationConfig;
  const sliceValueModifiers = sliceGenConfig?.sliceValueModifiers;

  const wormholesPerSlice = sliceGenConfig?.wormholesPerSlice;
  const sliceLimits = nucleusSliceLimits(sliceGenConfig);
  const slicePositions = {
    equidistantIndices: [],
    mecatolPath: config.mecatolPathSystemIndices ?? [],
  };

  // a bit hacky, but works for now
  // this changes between heisen and heisen8p
  const targets: Record<ChoosableTier, number> =
    config.type === "heisen"
      ? {
          high: 6,
          med: 6,
          low: 6,
          red: 12,
        }
      : {
          high: 7,
          med: 8,
          low: 7,
          red: 15,
        };

  // if we have more than 6 slices, we boost the 'targets'
  for (let i = 6; i < sliceCount; i++) {
    const slice = weightedChoice(SLICE_CHOICES);
    slice.forEach((tier) => (targets[tier] += 1));
  }

  const chosenMapLocations: Record<number, SystemId> = {};
  let chosenSliceSystems: SystemId[] = [];

  const remainingSystems = () => {
    const chosenMap = Object.values(chosenMapLocations);
    return systemPool.filter(
      (id) => !chosenMap.includes(id) && !chosenSliceSystems.includes(id),
    );
  };
  const usedSystems = () => {
    const remaining = remainingSystems();
    return systemPool.filter((id) => !remaining.includes(id));
  };

  const { numAlphas: totalNumAlphas, numBetas: totalNumBetas } =
    weightedChoice(ALL_WORMHOLES);
  const totalNumLegendaries = weightedChoice(ALL_LEGENDARIES);

  const { numAlphas, numBetas } = weightedChoice(MAP_WORMHOLES);
  const numLegendaries = weightedChoice(MAP_LEGENDARIES);

  // With "wormholes per slice" on, keep one wormhole per slice off the map.
  const reservedForSlices = sliceWormholeCandidates(
    systemPool,
    wormholesPerSlice,
  ).slice(0, sliceCount);

  // --------------------------------------------------
  // Step 1: Distribute alphas/betas/legendaries on map.
  // --------------------------------------------------
  const alphas = shuffle(
    systemPool.filter(
      (id) =>
        systemData[id].wormholes.includes("ALPHA") &&
        !reservedForSlices.includes(id),
    ),
  );

  const betas = shuffle(
    systemPool.filter(
      (id) =>
        systemData[id].wormholes.includes("BETA") &&
        !reservedForSlices.includes(id),
    ),
  );

  const legendaries = shuffle(
    systemPool.filter(
      (id) => !!systemData[id].planets.find((p) => p.legendary),
    ),
  );

  const tileLocations = shuffle(
    config.modifiableMapTiles.map((idx) => ({
      mapIdx: idx,
      position: mapStringOrder[idx],
    })),
  );

  const alphaSpots = distributeByDistance(
    tileLocations,
    alphas,
    Math.min(numAlphas, alphas.length),
  );
  const betaSpots = distributeByDistance(
    tileLocations,
    betas,
    Math.min(numBetas, betas.length),
  );
  const legendarySpots = distributeByDistance(
    tileLocations,
    legendaries,
    numLegendaries,
  );

  // promote found tiles to chosenSpots
  alphaSpots.forEach(
    ({ location, systemId }) =>
      (chosenMapLocations[location.mapIdx] = systemId),
  );
  betaSpots.forEach(
    ({ location, systemId }) =>
      (chosenMapLocations[location.mapIdx] = systemId),
  );

  legendarySpots.forEach(
    ({ location, systemId }) =>
      (chosenMapLocations[location.mapIdx] = systemId),
  );

  // calculate remaining alphas, betas, and wormholes to fill in slices
  // considering the ones put on the map
  const remainingAlphas = Math.max(totalNumAlphas - numAlphas, 0);
  const remainingBetas = Math.max(totalNumBetas - numBetas, 0);
  const remainingLegendaries = Math.max(
    totalNumLegendaries - numLegendaries,
    0,
  );

  // ---------------------------------------------------------------------------------
  // Step 2: Generate slices, distributing remaining alphas/betas/legendaries equally
  // ---------------------------------------------------------------------------------
  const sliceSearch = searchSlices(
    nucleusSliceSpec(sliceCount, remainingSystems(), {
      ...sliceLimits,
      minAlphas: remainingAlphas,
      minBetas: remainingBetas,
      minLegendaries: remainingLegendaries,
    }, slicePositions.mecatolPath, timeLimitMs),
  );
  const slices = sliceSearch.slices;
  const slicesFailure = sliceSearch.valid ? undefined : sliceSearch.failure;
  if (!slices) {
    return { map: generateEmptyMap(config), slices, valid: false, slicesFailure };
  }
  // promote the chosen slice systems.
  chosenSliceSystems = slices.flat(1);

  // Adjust targets by chosen systems
  usedSystems().forEach((id) => {
    const tier = calculateTier(systemData[id]) as ChoosableTier; // Unsafe typecast.
    targets[tier] = Math.max(targets[tier] - 1, 0);
  });

  // categorize remaining systems into tiers
  const tieredSystems = getTieredSystems(remainingSystems());

  // ---------------------------------------------------------------------------------
  // Step 3: Generate and balance the core slices around Mecatol Rex
  // ---------------------------------------------------------------------------------
  // Track which core slice positions are already occupied by alphas/betas/legendaries
  if (settings.type === "heisen") {
    const coreSlicePositions = CORE_SLICES.flat();
    const occupiedCorePositions: Record<number, SystemId> = {};

    coreSlicePositions.forEach((pos) => {
      if (chosenMapLocations[pos]) {
        occupiedCorePositions[pos] = chosenMapLocations[pos];
      }
    });

    // Define tier weightings for core slices using the same distribution as for player slices
    const coreSliceTiers: TieredSlice[] = [];
    for (let i = 0; i < 6; i++) {
      const tierValues = shuffle(weightedChoice(SLICE_CHOICES));
      coreSliceTiers.push(tierValues);
    }

    // Fill core slices with appropriate tier systems, avoiding adjacent anomalies
    fillCoreSlices(
      CORE_SLICES,
      coreSliceTiers,
      tieredSystems,
      chosenMapLocations,
      occupiedCorePositions,
      sliceValueModifiers,
    );
  }

  // Select random target number of low/med/high systems for the remaining tiles,
  // and then shuffle.
  const updatedTieredSystems = getTieredSystems(remainingSystems());
  const systemsToPullFrom = shuffle(
    [
      ...shuffle(updatedTieredSystems.low).slice(0, targets.low),
      ...shuffle(updatedTieredSystems.med).slice(0, targets.med),
      ...shuffle(updatedTieredSystems.high).slice(0, targets.high),
      ...shuffle(updatedTieredSystems.red).slice(0, targets.red),
    ].flat(1),
  );

  // ------------------------------------------------
  // Step 4: Distribute remaining systems on the map.
  // ------------------------------------------------
  tileLocations.forEach((location) => {
    if (!chosenMapLocations[location.mapIdx] && systemsToPullFrom.length > 0) {
      chosenMapLocations[location.mapIdx] = systemsToPullFrom.pop()!;
    }
  });

  // ------------------------------------------------
  // Step 5: Adjust to balance planet traits
  // ------------------------------------------------
  // since we fix a number of wormholes and legendaries, this biases
  // the random sampling towards blue/red planets. we do some post-processing
  // to ensure that the distribution of planet traits is more balanced.
  const { swaps } = rebalanceTraits(
    usedSystems(),
    remainingSystems(),
    [],
    0,
    10,
    chosenMapLocations,
  );
  swaps.forEach(({ toRemove, toAdd }) => {
    // swap on map, if on map
    const idx = Object.values(chosenMapLocations).indexOf(toRemove);
    if (idx !== -1) {
      const mapIdx = Object.keys(chosenMapLocations)[idx];
      chosenMapLocations[Number(mapIdx)] = toAdd;
      return;
    }

    // swap on slices, if in slices and the slice still meets the settings
    const sliceIdx = slices.findIndex((slice) => slice.includes(toRemove));
    if (sliceIdx !== -1) {
      const swapped = slices[sliceIdx].map((id) => (id === toRemove ? toAdd : id));
      if (!slicesFailure && sliceMeetsLimits(swapped, sliceLimits, slicePositions, sliceIdx)) {
        slices[sliceIdx] = swapped;
      }
      return;
    }
  });

  const map = generateEmptyMap(config);
  Object.entries(chosenMapLocations).forEach(([mapIdx, systemId]) => {
    const existing = map[Number(mapIdx)];
    map[Number(mapIdx)] = {
      ...existing,
      type: "SYSTEM",
      systemId,
    };
  });

  // ------------------------------------------------
  // Step 6: Validate slices, map and core slice balance
  // ------------------------------------------------
  // The search already met the slice settings; this re-checks them after the
  // trait swaps with the app's own value calculation.
  if (slicesFailure) return { map, slices, valid: false, slicesFailure };
  if (
    !slices.every((slice, sliceIdx) =>
      sliceMeetsLimits(slice, sliceLimits, slicePositions, sliceIdx),
    )
  ) {
    return { map, slices, valid: false };
  }

  if (settings.type === "heisen") {
    const coreSliceValues = calculateCoreSliceValues(
      CORE_SLICES,
      chosenMapLocations,
      sliceValueModifiers,
    );

    const minCoreSpend = Math.min(...coreSliceValues);
    const maxCoreSpend = Math.max(...coreSliceValues);

    // Calculate maximum difference between core slices (measure of balance)
    const coreSliceBalance = maxCoreSpend - minCoreSpend;

    // Count total red tiles
    const mapRedCount = Object.values(chosenMapLocations).filter(
      (id) => systemData[id].type === "RED",
    ).length;
    const sliceRedCount = slices
      .flat()
      .filter((id) => systemData[id].type === "RED").length;
    const redTileCount = mapRedCount + sliceRedCount;

    const mapStats = calculateMapStats(slices, map);

    if (
      redTileCount < MIN_RED_TILES ||
      mapStats.totalLegendary > 4 ||
      minCoreSpend < CORE_SLICE_MIN_OPTIMAL ||
      maxCoreSpend > CORE_SLICE_MAX_OPTIMAL ||
      coreSliceBalance > CORE_SLICE_MAX_BALANCE ||
      hasAdjacentAnomalies(chosenMapLocations)
    ) {
      return { map, slices, valid: false };
    }
  }

  return { map, slices, valid: true };
}

function calculateCoreSliceValues(
  coreSlices: number[][],
  chosenMapLocations: Record<number, SystemId>,
  sliceValueModifiers?: Partial<SliceValueModifiers>,
): number[] {
  return coreSlices.map((positions) => {
    const { systems, config } = compactSliceSlots(
      positions.map((pos) => systemData[chosenMapLocations[pos]]),
      { ...sliceValueModifiers, ...CORE_SLICE_VALUE_CONFIG },
    );
    return calculateSliceValue(systems, config);
  });
}

/**
 * Fill the core slices with systems of appropriate tiers,
 * avoiding adjacent anomalies and balancing optimal values
 */
function fillCoreSlices(
  coreSlices: number[][],
  coreSliceTiers: TieredSlice[],
  tieredSystems: Record<ChoosableTier, SystemId[]>,
  chosenMapLocations: Record<number, SystemId>,
  occupiedCorePositions: Record<number, SystemId>,
  sliceValueModifiers?: Partial<SliceValueModifiers>,
) {
  // For each core slice
  for (let i = 0; i < coreSlices.length; i++) {
    const slicePositions = coreSlices[i];
    const sliceTiers = coreSliceTiers[i];

    // For each position in the slice
    for (let j = 0; j < slicePositions.length; j++) {
      const position = slicePositions[j];

      // Skip positions already filled by wormholes/legendaries
      if (occupiedCorePositions[position]) continue;

      // Get the desired tier for this position
      const desiredTier = sliceTiers[j] as ChoosableTier;

      // Prefer systems that would not put two anomalies next to each other
      const adjacentSystemIds = getAdjacentPositions(position)
        .map((pos) => chosenMapLocations[pos])
        .filter(Boolean);
      const fitsNeighbors = (id: SystemId) =>
        adjacentSystemIds.every((adj) =>
          areSystemsCompatibleAdjacent(id, adj, ANOMALY_RULES),
        );

      let candidateSystems = tieredSystems[desiredTier].filter(fitsNeighbors);

      // If no suitable systems in the desired tier, try other tiers
      if (candidateSystems.length === 0) {
        const alternativeTiers: ChoosableTier[] = ["high", "med", "low", "red"];
        for (const tier of alternativeTiers) {
          if (tier !== desiredTier) {
            candidateSystems = tieredSystems[tier].filter(fitsNeighbors);
            if (candidateSystems.length > 0) break;
          }
        }
      }

      // If still no suitable systems, use any system from the desired tier
      if (candidateSystems.length === 0)
        candidateSystems = tieredSystems[desiredTier];

      // Pre-evaluate how each candidate would affect the slice's optimal value
      if (candidateSystems.length > 1) {
        // Value the slice as it would be with each candidate at this position
        const sliceValueWith = new Map(
          candidateSystems.map((candidate) => [
            candidate,
            calculateCoreSliceValues(
              [slicePositions],
              { ...chosenMapLocations, [position]: candidate },
              sliceValueModifiers,
            )[0],
          ]),
        );

        // Sort candidates by how well they balance the slice
        candidateSystems.sort((a, b) => {
          const totalA = sliceValueWith.get(a)!;
          const totalB = sliceValueWith.get(b)!;

          // Prioritize systems that keep the slice within optimal range
          const aInRange =
            totalA >= CORE_SLICE_MIN_OPTIMAL &&
            totalA <= CORE_SLICE_MAX_OPTIMAL;

          const bInRange =
            totalB >= CORE_SLICE_MIN_OPTIMAL &&
            totalB <= CORE_SLICE_MAX_OPTIMAL;

          if (aInRange && !bInRange) return -1;
          if (!aInRange && bInRange) return 1;

          // If both in range or both out of range, prefer the one closer to the middle of the range
          const targetOptimal =
            (CORE_SLICE_MIN_OPTIMAL + CORE_SLICE_MAX_OPTIMAL) / 2;

          return (
            Math.abs(totalA - targetOptimal) - Math.abs(totalB - targetOptimal)
          );
        });
      }

      // If we have candidates, select one and assign it
      if (candidateSystems.length > 0) {
        const selectedSystem = candidateSystems[0];
        chosenMapLocations[position] = selectedSystem;

        // Remove the selected system from tieredSystems
        const tierIndex = tieredSystems[desiredTier].indexOf(selectedSystem);
        if (tierIndex !== -1) tieredSystems[desiredTier].splice(tierIndex, 1);
      }
    }
  }
}

type Swap = { toRemove: SystemId; toAdd: SystemId };
const rebalanceTraits = (
  usedSystems: SystemId[],
  availableSystems: SystemId[],
  swaps: Swap[] = [],
  attempts: number = 0,
  maxAttempts: number = 10,
  mapLocations: Record<number, SystemId> = {},
): { swaps: Swap[] } => {
  // Create copies of arrays to avoid modifying the originals
  const usedSystemsCopy = [...usedSystems];
  const availableSystemsCopy = [...availableSystems];

  // Count planet traits in the current used systems
  const planetTraits = countPlanetTraits(usedSystemsCopy);
  const { spread, maxTrait, minTrait } = calculateSpread(planetTraits);

  // Exit conditions: spread is acceptable or too many attempts
  if (spread < 3 || attempts >= maxAttempts) return { swaps };

  const systemsOnMap = Object.values(mapLocations);

  // Find best swap that reduces the trait imbalance
  let bestSwap: {
    toRemove: SystemId;
    toAdd: SystemId;
    newSpread: number;
  } | null = null;

  // First, identify systems that have the most common trait and could be swapped out
  const candidatesToRemove = usedSystemsCopy
    .filter((id) => {
      // Must have at least one planet with the most common trait
      const hasMaxTrait = systemData[id].planets.some(({ trait }) =>
        trait?.includes(maxTrait),
      );
      // If it's on the map and has wormholes, don't swap it to avoid breaking wormhole placement
      const isSafeToRemove = !(
        systemsOnMap.includes(id) && systemData[id].wormholes.length > 0
      );
      return hasMaxTrait && isSafeToRemove;
    })
    .sort(
      // Sort by how many planets have the max trait, most first
      (a, b) =>
        systemData[b].planets.filter(({ trait }) => trait?.includes(maxTrait))
          .length -
        systemData[a].planets.filter(({ trait }) => trait?.includes(maxTrait))
          .length,
    );

  // Try each candidate for removal
  for (const toRemove of candidatesToRemove) {
    // Find possible additions that have the least common trait
    const possibleAdditions = availableSystemsCopy.filter((id) => {
      // Must have at least one planet with the least common trait
      const hasMinTrait = systemData[id].planets.some(({ trait }) =>
        trait?.includes(minTrait),
      );

      // Planet count constraint is relaxed - allow +/-1 difference to increase swap opportunities
      const planetCountMatches =
        Math.abs(
          systemData[id].planets.length - systemData[toRemove].planets.length,
        ) <= 1;

      // If the system to remove is on the map and has wormholes, ensure replacement also has wormholes
      const wormholesMatch =
        systemsOnMap.includes(toRemove) &&
        systemData[toRemove].wormholes.length > 0
          ? systemData[id].wormholes.length > 0
          : true;

      return hasMinTrait && planetCountMatches && wormholesMatch;
    });

    // Evaluate each possible swap to find the one that gives the best balance
    for (const toAdd of possibleAdditions) {
      // Create a temporary state with this swap applied
      const tempUsed = usedSystemsCopy
        .filter((id) => id !== toRemove)
        .concat(toAdd);

      // Calculate the new trait distribution
      const newTraits = countPlanetTraits(tempUsed);
      const { spread: newSpread } = calculateSpread(newTraits);

      // Update best swap if this one is better
      if (bestSwap === null || newSpread < bestSwap.newSpread) {
        bestSwap = { toRemove, toAdd, newSpread };
      }
    }
  }

  // If no swap was found that improves balance, return current swaps
  if (!bestSwap || bestSwap.newSpread >= spread) {
    return { swaps };
  }

  // Apply the best swap
  const { toRemove, toAdd } = bestSwap;

  // Update the passed-in arrays for the next iteration
  const newUsedSystems = usedSystemsCopy
    .filter((id) => id !== toRemove)
    .concat(toAdd);
  const newAvailableSystems = availableSystemsCopy
    .filter((id) => id !== toAdd)
    .concat(toRemove);

  // Add this swap to our list of swaps
  swaps.push({ toRemove, toAdd });

  // Continue rebalancing recursively
  return rebalanceTraits(
    newUsedSystems,
    newAvailableSystems,
    swaps,
    attempts + 1,
    maxAttempts,
    mapLocations,
  );
};

/**
 * Given a count of planet traits, calculate the spread between the highest and lowest trait.
 */
const calculateSpread = (planetTraits: Record<PlanetTrait, number>) => {
  const traitValues = Object.values(planetTraits);
  const maxTrait = Object.keys(planetTraits).find(
    (trait) => planetTraits[trait as PlanetTrait] === Math.max(...traitValues),
  ) as PlanetTrait;
  const minTrait = Object.keys(planetTraits).find(
    (trait) => planetTraits[trait as PlanetTrait] === Math.min(...traitValues),
  ) as PlanetTrait;
  const spread = Math.max(...traitValues) - Math.min(...traitValues);

  return { spread, maxTrait, minTrait };
};

/**
 * Count the number of planet traits in the used systems.
 */
const countPlanetTraits = (used: SystemId[]) => {
  const planetTraits: Record<PlanetTrait, number> = {
    HAZARDOUS: 0,
    CULTURAL: 0,
    INDUSTRIAL: 0,
  };

  used.forEach((id) => {
    systemData[id].planets.forEach(({ trait: traits }) => {
      if (traits) {
        for (const trait of traits) {
          planetTraits[trait] += 1;
        }
      }
    });
  });

  return planetTraits;
};

/**
 * Nucleus player slices (also std4p, and slice rerolls): slices of three
 * tiles following SLICE_CHOICES tier patterns, found with the slice search.
 */
export function generateSlices(
  sliceCount: number,
  availableSystems: SystemId[],
  config: SliceGenerationConfig = {
    numAlphas: 0,
    numBetas: 0,
    minLegendaries: 0,
  },
) {
  const result = searchSlices(
    nucleusSliceSpec(
      sliceCount,
      availableSystems,
      limitsFromConfig(config, {
        minAlphas: config.numAlphas,
        minBetas: config.numBetas,
        minLegendaries: config.minLegendaries,
      }),
      config.mecatolPathSystemIndices ?? [],
    ),
  );
  if (result.valid) return result.slices;
  recordSliceSearchFailure(result.failure);
  return config.allowClosestSlices ? result.slices : undefined;
}

const NUCLEUS_TIERS = new Set(["low", "med", "high", "red"]);

function nucleusSliceSpec(
  sliceCount: number,
  pool: SystemId[],
  limits: SliceLimits,
  mecatolPath: number[],
  timeLimitMs?: number,
) {
  return {
    sliceCount,
    pool,
    tierOf: (id: SystemId) => {
      const tier = calculateTier(systemData[id]);
      return NUCLEUS_TIERS.has(tier) ? (tier as ChoosableTier) : undefined;
    },
    rollPatterns: () =>
      Array.from({ length: sliceCount }, () => weightedChoice(SLICE_CHOICES)),
    equidistantIndices: [],
    mecatolPath,
    // Avoid two alphas, betas or legendaries in one slice.
    limits: { ...limits, oneSpecialEach: true },
    validateSlice: (slice: SystemId[], sliceIdx: number) =>
      sliceMeetsLimits(slice, limits, { equidistantIndices: [], mecatolPath }, sliceIdx),
    timeLimitMs,
  };
}

/**
 * Shuffled systems that can be a slice's wormhole under the "wormholes per
 * slice" setting (none when it is off).
 */
function sliceWormholeCandidates(
  systems: SystemId[],
  mode: SliceGenerationConfig["wormholesPerSlice"],
) {
  if (!mode || mode === "any") return [];
  const count = mode === "exactlyOne" ? 1 : Infinity;
  return shuffle(
    systems.filter((id) => {
      const n = countedWormholes(systemData[id]);
      return n >= 1 && n <= count;
    }),
  );
}

type Location = { mapIdx: number; position: { x: number; y: number } };

function distributeByDistance(
  availableLocations: Location[],
  availableSystems: SystemId[],
  numSpots: number,
  minDistance: number = 3,
) {
  const chosen: { location: Location; systemId: SystemId }[] = [];

  for (let i = 0; i < numSpots; i++) {
    // First tile gets placed randomly on any spot.
    if (i === 0) {
      const location = availableLocations.pop()!;
      chosen.push({ location, systemId: availableSystems.pop()! });
      continue;
    }

    // Loop through all other available locations
    // compute the distance to all the already chosen locations,
    // where the distance is the distance to the closest chosen location.
    const sortedLocations = availableLocations
      .map((candidate) => ({
        location: candidate,
        minDistance: Math.min(
          ...chosen.map((c) =>
            axialDistance(c.location.position, candidate.position),
          ),
        ),
      }))
      .sort((a, b) => a.minDistance - b.minDistance);

    // Get a location with distance >= minDistance,
    // or the furthest away if there is no such location.
    const chosenLocation =
      sortedLocations.find((d) => d.minDistance >= minDistance)?.location ??
      sortedLocations.pop()!.location;

    // remove the location from the list of available locations
    availableLocations.splice(availableLocations.indexOf(chosenLocation), 1);

    // Add chosen tile to the list of chosen tiles.
    chosen.push({
      location: chosenLocation,
      systemId: availableSystems.pop()!,
    });
  }

  return chosen;
}
