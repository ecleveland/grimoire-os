'use client';

import type { SpellEntry, SrdSpell } from '@/lib/types';
import { toSpellEntry, type SpellDrawerRow as Row } from '@/lib/character-spells';
import DropdownMenu from '@/components/DropdownMenu';
import SpellDetail from '@/components/SpellDetail';

/** The C, R and M markers for a spell's concentration, ritual and material flags. */
export function SpellFlags({
  spell,
}: {
  spell: Pick<SpellEntry, 'concentration' | 'ritual' | 'material'>;
}) {
  return (
    <span className="inline-flex gap-1 font-semibold text-indigo-600 dark:text-indigo-400">
      {spell.concentration && (
        <abbr title="Concentration" data-testid="flag-concentration">
          C
        </abbr>
      )}
      {spell.ritual && (
        <abbr title="Ritual" data-testid="flag-ritual">
          R
        </abbr>
      )}
      {spell.material && (
        <abbr title="Material" data-testid="flag-material">
          M
        </abbr>
      )}
    </span>
  );
}

/** Stands where the prepared toggle would be on an always-prepared spell. */
export function PreparedLock({ testId }: { testId?: string }) {
  return (
    <span
      role="img"
      aria-label="Always prepared"
      title="Always prepared"
      data-testid={testId}
      className="inline-block text-indigo-600 dark:text-indigo-400"
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor" className="h-3.5 w-3.5">
        <path d="M8 1a3.5 3.5 0 0 0-3.5 3.5V7H4a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V8a1 1 0 0 0-1-1h-.5V4.5A3.5 3.5 0 0 0 8 1Zm2 6H6V4.5a2 2 0 1 1 4 0V7Z" />
      </svg>
    </span>
  );
}

interface SpellDrawerRowProps {
  row: Row;
  /** Lets the list find this row's element after the row has moved. */
  focusKey: string;
  /** The character has the spell ready: prepared, or simply held for a cantrip. */
  on: boolean;
  /** The full catalog row, from the class list or from a lookup by id. */
  catalogSpell?: SrdSpell;
  /** The entry links to a catalog spell that no longer exists. */
  notInCatalog: boolean;
  expanded: boolean;
  onToggle: () => void;
  onToggleDetails: () => void;
  onSetAlwaysPrepared: (on: boolean) => void;
}

export default function SpellDrawerRow({
  row,
  focusKey,
  on,
  catalogSpell,
  notInCatalog,
  expanded,
  onToggle,
  onToggleDetails,
  onSetAlwaysPrepared,
}: SpellDrawerRowProps) {
  const { name, entry } = row;
  const always = Boolean(entry?.alwaysPrepared);
  const shown = row.spell ? toSpellEntry(row.spell) : entry;

  return (
    <li
      data-testid={`drawer-spell-${name}`}
      data-row-key={focusKey}
      className="py-2 border-b border-gray-100 dark:border-gray-700 last:border-0"
    >
      <div className="flex items-start gap-3">
        <div className="flex h-5 w-5 shrink-0 items-center justify-center">
          {always ? (
            <PreparedLock />
          ) : (
            <button
              type="button"
              aria-label={`Toggle ${name}`}
              aria-pressed={on}
              onClick={onToggle}
              className={`h-5 w-5 rounded focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                on
                  ? 'bg-indigo-600 dark:bg-indigo-400'
                  : 'border border-gray-400 dark:border-gray-500 hover:border-indigo-500'
              }`}
            />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <button
            type="button"
            aria-label={`Show ${name} details`}
            aria-expanded={expanded}
            onClick={onToggleDetails}
            className="max-w-full break-words text-left text-sm font-medium text-indigo-600 dark:text-indigo-400 hover:underline focus:outline-none focus:ring-2 focus:ring-indigo-500 rounded-sm"
          >
            {name}
          </button>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-gray-500 dark:text-gray-400">
            <span>{shown?.castingTime ?? '—'}</span>
            <span>{shown?.range ?? '—'}</span>
            {shown && <SpellFlags spell={shown} />}
            {notInCatalog && (
              <span className="rounded bg-gray-100 dark:bg-gray-700 px-1.5 py-0.5 text-gray-600 dark:text-gray-300">
                Not in catalog
              </span>
            )}
          </div>
        </div>
        {entry && (
          <DropdownMenu
            align="right"
            label={<span className="sr-only">Options for {name}</span>}
            items={[
              {
                label: always ? 'Remove always prepared' : 'Mark always prepared',
                onSelect: () => onSetAlwaysPrepared(!always),
              },
            ]}
            buttonClassName="rounded px-1.5 text-sm text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        )}
      </div>
      {expanded && (
        <div className="mt-2 rounded-lg bg-gray-50 dark:bg-gray-900/40 p-3">
          {catalogSpell ? <SpellDetail spell={catalogSpell} /> : <StoredDetail entry={entry} />}
        </div>
      )}
    </li>
  );
}

/** What the sheet itself stores about a spell, for one with no catalog text. */
function StoredDetail({ entry }: { entry?: SpellEntry }) {
  const fields = [
    ['Casting Time', entry?.castingTime ?? '—'],
    ['Range', entry?.range ?? '—'],
    ['Notes', entry?.notes],
  ].filter(([, value]) => value);
  return (
    <dl className="space-y-2">
      {fields.map(([label, value]) => (
        <div key={label}>
          <dt className="text-sm font-medium text-gray-700 dark:text-gray-300">{label}</dt>
          <dd className="text-sm text-gray-600 dark:text-gray-400">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
