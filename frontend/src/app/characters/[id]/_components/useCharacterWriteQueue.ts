'use client';

import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ApiError, apiFetch } from '@/lib/api';
import { apiQueryKey, invalidateApiPath } from '@/lib/query';
import { useWriteQueue, type WriteQueue } from '@/lib/use-write-queue';
import type { Character } from '@/lib/types';
import { CHARACTER_CONFLICT_MESSAGE, type CharacterPatch } from './useCharacterMutation';

function isConflict(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409;
}

/**
 * A write queue for one stored character field, sent through the same PATCH
 * and `expectedVersion` lock as `useCharacterMutation`. Each write merges its
 * response into the cached character, so the sheet has the new version at once,
 * and then refetches it. Only a write made while the page is hiding sets
 * `keepalive`, so it can outlive the page. Every write cannot set it, because
 * browsers cap keepalive bodies at 64 KiB and a large `spells` or `inventory`
 * value would fail.
 *
 * A 409 refetches and toasts the sheet's conflict message. Any other failure
 * only logs, because the consumer shows the error state and a retry.
 */
export function useCharacterWriteQueue<K extends keyof CharacterPatch>(
  character: Character,
  field: K
): WriteQueue<Character[K]> {
  const queryClient = useQueryClient();
  const path = `/characters/${character.id}`;

  return useWriteQueue<Character[K]>({
    value: character[field],
    version: character.version,
    send: async (value, version, { unloading }) => {
      const updated = await apiFetch<Character>(path, {
        method: 'PATCH',
        keepalive: unloading,
        body: JSON.stringify({ [field]: value, expectedVersion: version }),
      });
      // A merge, because GET returns more fields than PATCH does. It comes before
      // the invalidate, because a cache write clears the invalidated mark.
      queryClient.setQueryData<Character>(apiQueryKey(path), old =>
        old ? { ...old, ...updated } : old
      );
      void invalidateApiPath(queryClient, path).catch(err =>
        console.error('Failed to refetch character after write:', err)
      );
      return updated;
    },
    isConflict,
    onConflict: () => {
      void invalidateApiPath(queryClient, path).catch(err =>
        console.error('Failed to refetch character after conflict:', err)
      );
      toast.error(CHARACTER_CONFLICT_MESSAGE);
    },
    onError: err => console.error('Failed to write character:', err),
  });
}
