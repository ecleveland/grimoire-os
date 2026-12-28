'use client';

import { useId, useState } from 'react';
import type { SpellEntry, SrdSpell } from '@/lib/types';
import { clampIntToRange } from '@/lib/form-helpers';
import SrdSpellSearch from '@/components/SrdSpellSearch';

const MAX_SPELL_LEVEL = 9;

const textInputClass =
  'px-2 py-1 text-sm rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-white';

interface SpellAddFormProps {
  onAddCatalog: (spell: SrdSpell) => void;
  /** Receives an entry typed by hand, with no catalog link. */
  onAddFree: (entry: SpellEntry) => void;
  disabled?: boolean;
}

/** Adds a spell to a character, either typed by hand or picked from the catalog. */
export default function SpellAddForm({
  onAddCatalog,
  onAddFree,
  disabled = false,
}: SpellAddFormProps) {
  const levelId = useId();
  const [name, setName] = useState('');
  const [level, setLevel] = useState('1');

  const addFree = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const spellLevel = clampIntToRange(level, 0, MAX_SPELL_LEVEL);
    onAddFree({ level: spellLevel, name: trimmed, prepared: spellLevel > 0 });
    setName('');
    setLevel('1');
  };

  return (
    <div data-testid="add-spell-form" className="mt-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="New spell name"
          placeholder="Spell name"
          value={name}
          disabled={disabled}
          onChange={e => setName(e.target.value)}
          className={`flex-1 min-w-[8rem] ${textInputClass}`}
        />
        <label htmlFor={levelId} className="text-xs text-gray-500 dark:text-gray-400">
          Lv
        </label>
        <input
          id={levelId}
          type="number"
          min={0}
          max={MAX_SPELL_LEVEL}
          aria-label="New spell level"
          value={level}
          disabled={disabled}
          onChange={e => setLevel(e.target.value)}
          className={`w-16 ${textInputClass}`}
        />
        <button
          type="button"
          onClick={addFree}
          disabled={disabled || name.trim() === ''}
          className="px-3 py-1 text-xs font-medium rounded bg-green-600 text-white hover:bg-green-700 disabled:opacity-50"
        >
          Add spell
        </button>
      </div>
      <SrdSpellSearch
        onSelect={onAddCatalog}
        disabled={disabled}
        placeholder="Search the catalog to add a spell…"
      />
    </div>
  );
}
