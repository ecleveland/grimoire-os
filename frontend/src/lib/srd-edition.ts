/** The SRD edition the app's reference content follows. */
export const CURRENT_SRD_SOURCE = 'SRD 5.2.1';

/**
 * The label for a row from an older SRD edition, or null when the row needs
 * none. Homebrew and shared rows carry their own source strings and are
 * labelled by their content tier instead.
 */
export function legacyEditionLabel(source: string | null | undefined): string | null {
  if (!source || !source.startsWith('SRD ') || source === CURRENT_SRD_SOURCE) return null;
  return source;
}
