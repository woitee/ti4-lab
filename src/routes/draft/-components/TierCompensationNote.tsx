import { useDraft } from "~/draftStore";
import { Text } from "~/ui";

export function TierCompensationNote() {
  const valuePerTier = useDraft(
    (state) => state.draft.settings.sliceGenerationConfig?.factionTierCompensation,
  );
  if (!valuePerTier) return null;
  return (
    <Text size="xs" tone="muted">
      Slices compensated for faction tiers (X = {valuePerTier})
    </Text>
  );
}
