'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import type { Character, ClassSpellcasting, SpellEntry, SrdClass, SrdSpell } from '@/lib/types';
import { ApiError, apiFetch } from '@/lib/api';
import {
  addSpellEntry,
  buildSpellDrawerGroups,
  findSpellEntryIndex,
  isPrepared,
  prepareSpell,
  setAlwaysPreparedAt,
  spellPreparationSummary,
  unprepareSpellAt,
  type SpellCategorySummary,
  type SpellDrawerGroup,
  type SpellDrawerRow as Row,
} from '@/lib/character-spells';
import { apiQueryKey } from '@/lib/query';
import { useClassSpellList } from '@/lib/use-class-spell-list';
import type { WriteQueueStatus } from '@/lib/use-write-queue';
import ConfirmDialog from '@/components/ConfirmDialog';
import Drawer from '@/components/Drawer';
import SpellAddForm from './SpellAddForm';
import SpellDrawerRow from './SpellDrawerRow';
import { useCharacterWriteQueue } from './useCharacterWriteQueue';

const CHANGE_RULES: Record<NonNullable<ClassSpellcasting['preparationChange']>, string> = {
  'long-rest': 'Change your prepared spells when you finish a long rest',
  'long-rest-one': 'Replace one prepared spell when you finish a long rest',
  'level-up': 'Replace one prepared spell when you gain a level',
};

const SAVE_LABELS: Record<WriteQueueStatus, string> = {
  idle: '',
  saving: 'Saving…',
  saved: 'Saved',
  error: 'Not saved',
};

const NO_SPELLS: SpellEntry[] = [];

/** How long closing waits for a save before it offers to close without it. */
const CLOSE_WAIT_MS = 8000;

/** What closing asks: nothing, about a save that failed, or about one still running. */
type ClosePrompt = 'none' | 'failed' | 'pending';

/**
 * Only a failed save offers a discard. A save still running cannot be recalled,
 * so its prompt promises nothing about the change.
 */
const PROMPTS = {
  failed: {
    title: 'Discard unsaved spells?',
    description: 'Your latest spell changes could not be saved. Closing now discards them.',
    confirmLabel: 'Discard changes',
    cancelLabel: 'Keep editing',
    variant: 'danger',
  },
  pending: {
    title: 'Still saving your spells',
    description:
      'The save has not finished. You can close the drawer while it finishes, or wait here.',
    confirmLabel: 'Close anyway',
    cancelLabel: 'Keep waiting',
    variant: 'default',
  },
} as const;

/** A cantrip needs no preparing, so having it is enough. */
function isOn({ entry, level }: Row): boolean {
  return entry !== undefined && (level === 0 || isPrepared(entry));
}

/**
 * Where a row's entry sits in `spells`, or -1. A row can be one change behind
 * the working copy when clicks come quickly, so its stored index may be off.
 * Untouched entries keep their identity across changes, which finds them.
 */
function currentIndex(spells: SpellEntry[], row: Row): number {
  const index = row.entry ? spells.indexOf(row.entry) : -1;
  if (index !== -1 || !row.spell) return index;
  return findSpellEntryIndex(spells, row.spell);
}

function toggleRow(spells: SpellEntry[], row: Row, keepEntry: boolean): SpellEntry[] {
  if (isOn(row)) return unprepareSpellAt(spells, currentIndex(spells, row), { keepEntry });
  if (row.spell) return prepareSpell(spells, row.spell);
  const index = currentIndex(spells, row);
  return spells.map((s, i) => (i === index ? { ...s, prepared: true } : s));
}

/** Names the spell a row shows. Unlike `row.key`, it holds when other entries go. */
function rowIdentity({ spell, entry, level, name }: Row): string {
  return spell?.id ?? entry?.spellId ?? `${level}:${name}`;
}

interface SpellDrawerProps {
  character: Character;
  /** The character's resolved class, which has spellcasting data. */
  classData: SrdClass;
  /** The character's highest spell slot level, or 0 with no slots. */
  maxLevel: number;
  open: boolean;
  onClose: () => void;
}

/**
 * Lists the class's spells and lets the player choose which ones the character
 * has prepared. Each change shows at once and saves itself through the write
 * queue, so nothing here waits on the server or on a limit. Keep it mounted and
 * drive it with `open`, because `Drawer` hands focus back as `open` turns false.
 */
export default function SpellDrawer({
  character,
  classData,
  maxLevel,
  open,
  onClose,
}: SpellDrawerProps) {
  const queue = useCharacterWriteQueue(character, 'spells');
  const { change, flush, discard, retry, status } = queue;
  const spells = queue.value ?? NO_SPELLS;
  const list = useClassSpellList(classData.name, maxLevel, { enabled: open });
  const { byId, missing } = useOffListSpells(spells, list.data, open && !list.isPending);
  const groups = useMemo(
    () => buildSpellDrawerGroups(list.data ?? [], spells),
    [list.data, spells]
  );

  const [closePrompt, setClosePrompt] = useState<ClosePrompt>('none');
  const closingRef = useRef(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Numbers the close attempts. Moving it on makes a pending attempt's result
  // count for nothing.
  const closeAttemptRef = useRef(0);
  useEffect(
    () => () => {
      closeAttemptRef.current += 1;
      clearTimeout(closeTimerRef.current);
    },
    []
  );

  const handleClose = useCallback(async () => {
    // The prompt listens for the same Escape, which must not also close again.
    if (closePrompt !== 'none' || closingRef.current) return;
    closingRef.current = true;
    closeAttemptRef.current += 1;
    const attempt = closeAttemptRef.current;
    // A save can hang with no answer, which must not trap the player in here.
    closeTimerRef.current = setTimeout(() => {
      closingRef.current = false;
      setClosePrompt('pending');
    }, CLOSE_WAIT_MS);

    const clean = await flush();
    // The player answered the pending prompt, or the drawer is gone.
    if (attempt !== closeAttemptRef.current) return;
    clearTimeout(closeTimerRef.current);
    closingRef.current = false;
    setClosePrompt(clean ? 'none' : 'failed');
    if (clean) onClose();
  }, [closePrompt, flush, onClose]);

  const dismissPrompt = () => {
    closeAttemptRef.current += 1;
    setClosePrompt('none');
  };

  // The leveled entries of a class with a spellbook are the book, so a spell
  // stays in it when the player stops preparing it.
  const keepEntry = !!classData.spellcasting?.spellbook;

  const update = (next: (spells: SpellEntry[]) => SpellEntry[]) =>
    change(prev => next(prev ?? NO_SPELLS));

  return (
    <>
      <Drawer
        open={open}
        onClose={handleClose}
        label="Manage spells"
        testId="spell-drawer"
        header={
          <SpellDrawerHeader
            character={character}
            classData={classData}
            spells={spells}
            status={status}
            onRetry={retry}
          />
        }
      >
        {list.isError && (
          <div role="alert" className="mb-3 text-sm text-red-600 dark:text-red-400">
            Couldn&apos;t load the {classData.name} spell list.{' '}
            <button
              type="button"
              onClick={() => void list.refetch()}
              className="font-medium underline focus:outline-none focus:ring-2 focus:ring-indigo-500 rounded-sm"
            >
              Retry
            </button>
          </div>
        )}
        {list.isLoading && (
          <p role="status" className="mb-3 text-sm text-gray-500 dark:text-gray-400">
            Loading the {classData.name} spell list…
          </p>
        )}
        {list.isSuccess && groups.length === 0 && (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            No spells on the {classData.name} list at your level.
          </p>
        )}
        <SpellList
          groups={groups}
          byId={byId}
          missing={missing}
          onToggle={row => update(prev => toggleRow(prev, row, keepEntry))}
          onSetAlwaysPrepared={(row, on) =>
            update(prev => setAlwaysPreparedAt(prev, currentIndex(prev, row), on))
          }
        />
        <section className="mt-6 border-t border-gray-200 dark:border-gray-700 pt-4">
          <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
            Add a spell from outside the class list
          </h3>
          <SpellAddForm
            onAddCatalog={spell => update(prev => prepareSpell(prev, spell))}
            onAddFree={entry => update(prev => addSpellEntry(prev, entry))}
          />
        </section>
      </Drawer>
      {/* A sibling of the drawer, because the panel's transform would confine it. */}
      <ConfirmDialog
        {...PROMPTS[closePrompt === 'pending' ? 'pending' : 'failed']}
        open={closePrompt !== 'none'}
        onOpenChange={dismissPrompt}
        onConfirm={() => {
          if (closePrompt === 'failed') discard();
          onClose();
        }}
      />
    </>
  );
}

/**
 * Catalog rows for the linked entries the class list does not carry, looked up
 * one by one. `byId` also holds the class list. `missing` holds the ids the
 * catalog does not have. The API answers those with an empty 200, which
 * `apiFetch` turns into null, and a 404 means the same. Any other failure says
 * nothing about the spell.
 */
function useOffListSpells(
  spells: SpellEntry[],
  classSpells: SrdSpell[] | undefined,
  enabled: boolean
): { byId: Map<string, SrdSpell>; missing: Set<string> } {
  const byId = new Map((classSpells ?? []).map(spell => [spell.id, spell]));
  const ids = [...new Set(spells.map(s => s.spellId))].filter(
    (id): id is string => !!id && !byId.has(id)
  );
  const lookups = useQueries({
    queries: ids.map(id => {
      const path = `/srd/spells/${id}`;
      return {
        queryKey: apiQueryKey(path),
        // A query function must not resolve to undefined.
        queryFn: async () => (await apiFetch<SrdSpell | null>(path)) ?? null,
        retry: false,
        enabled,
      };
    }),
  });

  const missing = new Set<string>();
  lookups.forEach(({ data, isError, error }, i) => {
    if (data) byId.set(ids[i], data);
    const notFound = isError && error instanceof ApiError && error.status === 404;
    if (data === null || notFound) missing.add(ids[i]);
  });
  return { byId, missing };
}

function SpellDrawerHeader({
  character,
  classData,
  spells,
  status,
  onRetry,
}: {
  character: Character;
  classData: SrdClass;
  spells: SpellEntry[];
  status: WriteQueueStatus;
  onRetry: () => void;
}) {
  const { spellcasting } = classData;
  if (!spellcasting) return null;
  const summary = spellPreparationSummary(
    spellcasting,
    character.level,
    character.computed.spellcasting?.modifier ?? 0,
    spells
  );
  const rule = spellcasting.preparationChange && CHANGE_RULES[spellcasting.preparationChange];

  return (
    <div className="space-y-1">
      <h2 className="text-lg font-semibold text-gray-900 dark:text-white">{classData.name}</h2>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <Count testId="drawer-cantrip-count" label="Cantrips" summary={summary.cantrips} />
        <Count testId="drawer-prepared-count" label="Prepared" summary={summary.leveled} />
        {/* Always rendered, so a screen reader announces each change of the text. */}
        <span
          data-testid="drawer-save-state"
          role="status"
          className={
            status === 'error'
              ? 'font-semibold text-red-600 dark:text-red-400'
              : 'text-gray-500 dark:text-gray-400'
          }
        >
          {SAVE_LABELS[status]}
        </span>
        {status === 'error' && (
          <button
            type="button"
            onClick={onRetry}
            className="font-medium text-indigo-600 dark:text-indigo-400 underline focus:outline-none focus:ring-2 focus:ring-indigo-500 rounded-sm"
          >
            Retry save
          </button>
        )}
      </div>
      {rule && (
        <p
          data-testid="preparation-change-rule"
          className="text-xs text-gray-500 dark:text-gray-400"
        >
          {rule}
        </p>
      )}
    </div>
  );
}

function Count({
  testId,
  label,
  summary,
}: {
  testId: string;
  label: string;
  summary: SpellCategorySummary;
}) {
  return (
    <span
      data-testid={testId}
      className={
        summary.over
          ? 'text-amber-600 dark:text-amber-400 font-semibold'
          : 'text-gray-500 dark:text-gray-400'
      }
    >
      {label} {summary.count} / {summary.allowed}
    </span>
  );
}

/** Adds `value` to the set, or takes it out. */
function flipped<T>(set: Set<T>, value: T): Set<T> {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
}

/** Names a row and the side of the Always prepared mark it is on. */
function rowFocusKey(row: Row, always: boolean): string {
  return `${always ? 'always' : 'level'}/${rowIdentity(row)}`;
}

/**
 * The filters and the grouped rows. The filters and the unfolded rows live here
 * and not in `SpellDrawer`, so they start fresh each time the drawer opens. The
 * name filter shows even with no rows, because focus goes there when a toggle
 * removes the row it was on.
 */
function SpellList({
  groups,
  byId,
  missing,
  onToggle,
  onSetAlwaysPrepared,
}: {
  groups: SpellDrawerGroup[];
  byId: Map<string, SrdSpell>;
  missing: Set<string>;
  onToggle: (row: Row) => void;
  onSetAlwaysPrepared: (row: Row, on: boolean) => void;
}) {
  const [nameFilter, setNameFilter] = useState('');
  const [levelFilter, setLevelFilter] = useState<Set<number>>(new Set());
  const [ritualOnly, setRitualOnly] = useState(false);
  const [concentrationOnly, setConcentrationOnly] = useState(false);
  const [preparedOnly, setPreparedOnly] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const nameFilterRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Finds where focus belongs once the change it was set for has rendered.
  const nextFocusRef = useRef<(() => HTMLElement | null | undefined) | null>(null);

  useEffect(() => {
    const find = nextFocusRef.current;
    nextFocusRef.current = null;
    find?.()?.focus();
  });

  const toggle = (row: Row) => {
    const focused = document.activeElement;
    nextFocusRef.current = () => (focused?.isConnected ? null : nameFilterRef.current);
    onToggle(row);
  };

  // The row moves to another group, which unmounts the menu button that had focus.
  const setAlwaysPrepared = (row: Row, on: boolean) => {
    const key = rowFocusKey(row, on);
    nextFocusRef.current = () =>
      [...(listRef.current?.querySelectorAll<HTMLElement>('[data-row-key]') ?? [])]
        .find(el => el.dataset.rowKey === key)
        ?.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    onSetAlwaysPrepared(row, on);
  };

  const levels = [...new Set(groups.flatMap(g => g.rows.map(r => r.level)))].sort((a, b) => a - b);
  // A pressed level stops counting once its last row is gone, along with its chip.
  const activeLevels = levels.filter(level => levelFilter.has(level));
  const query = nameFilter.trim().toLowerCase();

  const matches = (row: Row) => {
    const flags = row.spell ?? row.entry;
    return (
      row.name.toLowerCase().includes(query) &&
      (activeLevels.length === 0 || activeLevels.includes(row.level)) &&
      (!ritualOnly || !!flags?.ritual) &&
      (!concentrationOnly || !!flags?.concentration) &&
      (!preparedOnly || isOn(row))
    );
  };
  const shownGroups = groups
    .map(group => ({ ...group, rows: group.rows.filter(matches) }))
    .filter(group => group.rows.length > 0);

  return (
    <div ref={listRef}>
      <div className="mb-3 space-y-2">
        <input
          ref={nameFilterRef}
          type="text"
          aria-label="Filter spells by name"
          placeholder="Filter by name"
          value={nameFilter}
          onChange={e => setNameFilter(e.target.value)}
          className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-indigo-500 focus:border-transparent"
        />
        {groups.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {levels.map(level => (
              <Chip
                key={level}
                label={level === 0 ? 'Cantrips' : `Level ${level}`}
                pressed={levelFilter.has(level)}
                onClick={() => setLevelFilter(prev => flipped(prev, level))}
              />
            ))}
            <Chip label="Ritual" pressed={ritualOnly} onClick={() => setRitualOnly(v => !v)} />
            <Chip
              label="Concentration"
              pressed={concentrationOnly}
              onClick={() => setConcentrationOnly(v => !v)}
            />
            <Chip
              label="Prepared only"
              pressed={preparedOnly}
              onClick={() => setPreparedOnly(v => !v)}
            />
          </div>
        )}
      </div>
      {groups.length > 0 && shownGroups.length === 0 && (
        <p className="text-sm text-gray-500 dark:text-gray-400">No spells match these filters.</p>
      )}
      {shownGroups.map(group => {
        const seen = new Map<string, number>();
        return (
          <section key={group.id} data-testid={`spell-group-${group.id}`} className="mb-4">
            {/* The offset cancels the drawer body's top padding, where rows would
                show above the heading. It stays below the row menu's z-20. */}
            <h3 className="sticky -top-4 z-10 bg-white dark:bg-gray-800 py-1 text-xs font-semibold uppercase text-gray-500 dark:text-gray-400 border-b border-gray-200 dark:border-gray-700">
              {group.label}
            </h3>
            <ul>
              {group.rows.map(row => {
                const id = rowIdentity(row);
                // The character can hold the same spell twice.
                const repeat = seen.get(id) ?? 0;
                seen.set(id, repeat + 1);
                const spellId = row.entry?.spellId;
                return (
                  <SpellDrawerRow
                    key={`${id}#${repeat}`}
                    focusKey={rowFocusKey(row, !!row.entry?.alwaysPrepared)}
                    row={row}
                    on={isOn(row)}
                    catalogSpell={row.spell ?? (spellId ? byId.get(spellId) : undefined)}
                    notInCatalog={!!spellId && missing.has(spellId)}
                    expanded={expanded.has(id)}
                    onToggle={() => toggle(row)}
                    onToggleDetails={() => setExpanded(prev => flipped(prev, id))}
                    onSetAlwaysPrepared={on => setAlwaysPrepared(row, on)}
                  />
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function Chip({
  label,
  pressed,
  onClick,
}: {
  label: string;
  pressed: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`rounded-full border px-2.5 py-0.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
        pressed
          ? 'border-indigo-600 bg-indigo-600 text-white dark:border-indigo-500 dark:bg-indigo-500'
          : 'border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:border-indigo-400'
      }`}
    >
      {label}
    </button>
  );
}
