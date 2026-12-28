'use client';

import { useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api';
import { apiQueryKey, invalidateApiPath } from '@/lib/query';
import { useOptimisticPatch } from '@/lib/use-optimistic-patch';
import type { Character } from '@/lib/types';

/**
 * Stored character fields the in-sheet play controls (VEG-349) may write.
 * Deliberately a narrow allow-list — these controls mutate stored state only;
 * derived values (DC, attack bonus, modifiers) come from the computed-stats
 * layer and are never patched from here. `level`/`experiencePoints`/`features`
 * are stored inputs too — the level-up assistant (VEG-411) writes them and the
 * computed layer re-derives proficiency, slot maxima, and XP progress.
 * `classes` moves with `level`, because the server requires the class levels
 * to add up to it.
 * `armorClass` is the manual AC override (VEG-410): the AC block sets it and
 * clears it back to null to fall through to the equipment-derived value.
 */
export type CharacterPatch = Partial<
  Pick<
    Character,
    | 'level'
    | 'classes'
    | 'experiencePoints'
    | 'armorClass'
    | 'hitPoints'
    | 'deathSaves'
    | 'hitDice'
    | 'heroicInspiration'
    | 'spellSlots'
    | 'spells'
    | 'currency'
    | 'inventory'
    | 'attunedItems'
    | 'conditions'
    | 'concentration'
    | 'exhaustion'
    | 'resources'
    | 'features'
  >
>;

/**
 * Per-call hooks for a single `patch`. `onSuccess` runs only once the write has
 * resolved — the rest summaries (VEG-487) use it so a toast can't announce a
 * change that then 409s, which reporting at dispatch time would do.
 */
export interface PatchOptions {
  onSuccess?: () => void;
}

export interface CharacterMutation {
  /** Fire-and-forget PATCH carrying the optimistic-lock `expectedVersion`. */
  patch: (fields: CharacterPatch, options?: PatchOptions) => void;
  /** True while a write is in flight — callers disable controls to serialize writes. */
  isSaving: boolean;
}

/**
 * Props an editable sheet section accepts, as a discriminated union so illegal
 * states are unrepresentable: a read-only section carries no write path, and an
 * editable one *must* carry both `onPatch` and `isSaving`. Omitting the props
 * entirely (`{}`) is read-only — the section's prior behavior.
 */
export type PlayControlProps =
  | { editable?: false }
  | {
      editable: true;
      onPatch: (fields: CharacterPatch, options?: PatchOptions) => void;
      isSaving: boolean;
    };

export interface ResolvedPlayControls {
  editable: boolean;
  /** Always callable: a no-op when the section is read-only, so consumers call
   * `patch(...)` without per-handler guards and gate only their rendering.
   *
   * Note the read-only no-op never invokes `options.onSuccess` — there is no
   * write to succeed. Don't put a continuation the UI depends on there (closing
   * a dialog, navigating); a read-only section would hang waiting for it. */
  patch: (fields: CharacterPatch, options?: PatchOptions) => void;
  isSaving: boolean;
}

/** Toast for a character write that hits a version conflict. Specs and E2E assert the wording. */
export const CHARACTER_CONFLICT_MESSAGE =
  'This character was changed elsewhere. Reloaded the latest version — try again.';

const NOOP_PATCH = () => {};

/** Normalize the editable/read-only prop union into always-safe values. */
export function resolvePlayControls(props: PlayControlProps): ResolvedPlayControls {
  return props.editable
    ? { editable: true, patch: props.onPatch, isSaving: props.isSaving }
    : { editable: false, patch: NOOP_PATCH, isSaving: false };
}

/**
 * Single write path for every quick-action on the sheet. One mutation instance
 * is shared across all controls so `isSaving` serializes writes: because each
 * control derives its next state from the current `character` prop (which only
 * updates once a successful write merges its response into the cached query),
 * disabling while a write is in flight prevents two clicks racing the same
 * `expectedVersion`.
 */
export function useCharacterMutation(character: Character): CharacterMutation {
  const queryClient = useQueryClient();
  const path = `/characters/${character.id}`;

  // The sheet reads this same `/characters/:id` query, so a successful write
  // merges the response into it and the new stored state and bumped version flow
  // back down before the next write. It is a merge because GET returns more
  // fields than PATCH does, and it comes before the invalidate because a cache
  // write clears the invalidated mark. The refetch then brings in the fields
  // PATCH leaves out, and a failed one goes to the console. `useOptimisticPatch`
  // owns the 409 rule: refetch, then ask the player to retry.
  const mutation = useOptimisticPatch<Character, CharacterPatch>(
    fields =>
      apiFetch<Character>(path, {
        method: 'PATCH',
        body: JSON.stringify({ ...fields, expectedVersion: character.version }),
      }),
    {
      path,
      conflictMessage: CHARACTER_CONFLICT_MESSAGE,
      errorMessage: 'Failed to update character',
      onSuccess: updated => {
        queryClient.setQueryData<Character>(apiQueryKey(path), old =>
          old ? { ...old, ...updated } : old
        );
        void invalidateApiPath(queryClient, path).catch(err =>
          console.error('Failed to refetch character after write:', err)
        );
      },
    }
  );

  return {
    patch: (fields, options) => mutation.mutate(fields, { onSuccess: options?.onSuccess }),
    isSaving: mutation.isPending,
  };
}
