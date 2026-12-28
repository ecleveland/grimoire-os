'use client';

import type { UseQueryResult } from '@tanstack/react-query';
import { useApiQueryAll } from '@/lib/query';
import type { SrdSpell } from '@/lib/types';

const MAX_SPELL_LEVEL = 9;

/**
 * A whole level from 0 to 9. The API reads an empty `maxLevel` as 0 without an
 * error, so a level that is not a finite number becomes an explicit 0.
 */
function toLevelCeiling(level: number): number {
  if (!Number.isFinite(level)) return 0;
  return Math.min(MAX_SPELL_LEVEL, Math.max(0, Math.trunc(level)));
}

/**
 * Every spell on a class's list from cantrips up to `maxLevel`, all pages
 * flattened. It makes no request while the class name is blank or `enabled` is
 * false. The query result comes back unchanged, so a caller can offer `refetch`
 * as a retry.
 */
export function useClassSpellList(
  className: string | undefined,
  maxLevel: number,
  options: { enabled?: boolean } = {}
): UseQueryResult<SrdSpell[], Error> {
  const name = className ?? '';
  const params = `class=${encodeURIComponent(name)}&maxLevel=${toLevelCeiling(maxLevel)}&limit=100`;
  return useApiQueryAll<SrdSpell>(`/srd/spells?${params}`, {
    enabled: name.trim() !== '' && options.enabled !== false,
  });
}
