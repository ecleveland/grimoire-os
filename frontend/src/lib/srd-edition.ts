/** The SRD edition the app's reference content follows. */
export const CURRENT_SRD_SOURCE = 'SRD 5.2.1';

/**
 * The source strings the backend stamps on user content, one per content tier.
 * They mirror HOMEBREW_SOURCE_LABEL and SHARED_SOURCE_LABEL in
 * backend/src/srd/homebrew-write.helpers.ts, which the frontend cannot import.
 */
const TIER_SOURCE_LABELS: ReadonlySet<string> = new Set(['Homebrew', 'Shared']);

/**
 * The label for seeded content that does not come from the current SRD, or null
 * when the row needs none. Homebrew and shared rows need none, because their
 * source only repeats their content tier.
 */
export function otherSourceLabel(source: string | null | undefined): string | null {
  if (!source || source === CURRENT_SRD_SOURCE || TIER_SOURCE_LABELS.has(source)) return null;
  return source;
}
