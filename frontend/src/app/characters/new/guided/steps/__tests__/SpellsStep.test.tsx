import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import SpellsStep from '../SpellsStep';
import {
  emptyCharacterFormValues,
  type CharacterFormValues,
} from '@/components/CharacterEditorForm';
import type { SrdClass, SrdSpell } from '@/lib/types';

const mockApiFetch = vi.fn();
vi.mock('@/lib/api', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const SC_BASE = {
  id: 'base',
  contentSource: 'srd',
  hitDie: 'd6',
  primaryAbilities: ['Intelligence'],
  savingThrows: ['Intelligence', 'Wisdom'],
  armorProficiencies: [],
  weaponProficiencies: [],
  skillChoices: [],
  toolProficiencies: [],
  numSkillChoices: 2,
  features: [],
  subclassLevel: 2,
  source: 'SRD',
} satisfies Partial<SrdClass>;

// Wizard — prepared caster: 3 cantrips, prepared = level + INT mod.
const WIZARD: SrdClass = {
  ...SC_BASE,
  id: 'wizard',
  name: 'Wizard',
  spellcasting: {
    ability: 'Intelligence',
    cantripsKnown: { 1: 3 },
    preparedFormula: 'level + intelligence modifier',
  },
};

// Sorcerer — known caster: 4 cantrips, 2 spells known.
const SORCERER: SrdClass = {
  ...SC_BASE,
  id: 'sorcerer',
  name: 'Sorcerer',
  spellcasting: {
    ability: 'Charisma',
    cantripsKnown: { 1: 4 },
    spellsKnown: { 1: 2 },
  },
};

let spellSeq = 0;
function spell(name: string, level: number, over: Partial<SrdSpell> = {}): SrdSpell {
  spellSeq += 1;
  return {
    id: `1111111${spellSeq.toString().padStart(1, '0')}-1111-1111-1111-111111111111`.slice(0, 36),
    name,
    level,
    school: 'Evocation',
    castingTime: '1 action',
    range: '60 feet',
    components: 'V, S',
    duration: 'Instantaneous',
    description: '…',
    classes: ['Wizard', 'Sorcerer'],
    ritual: false,
    concentration: false,
    source: 'SRD',
    contentSource: 'srd',
    ...over,
  };
}

const SPELLS: SrdSpell[] = [
  spell('Fire Bolt', 0),
  spell('Mage Hand', 0),
  spell('Light', 0),
  spell('Prestidigitation', 0),
  spell('Ray of Frost', 0),
  spell('Magic Missile', 1),
  spell('Shield', 1, { components: 'V, S' }),
  spell('Burning Hands', 1),
  spell('Mage Armor', 1, {
    components: 'V, S, M (cured leather)',
    material: 'a piece of cured leather',
  }),
];

// Mirror the real paginated `/srd/spells?class=…&level=…` endpoint: filter the
// fixture by the class + level query params and wrap it in a PaginatedResponse.
function routeApiFetch(classes: SrdClass[], spells: SrdSpell[] = SPELLS) {
  mockApiFetch.mockImplementation((path?: string) => {
    if (path === '/srd/classes') return Promise.resolve(classes);
    if (typeof path === 'string' && path.startsWith('/srd/spells')) {
      const params = new URLSearchParams(path.split('?')[1] ?? '');
      const cls = params.get('class');
      const level = params.get('level');
      const data = spells.filter(
        s => (!cls || s.classes.includes(cls)) && (level === null || s.level === Number(level))
      );
      return Promise.resolve({ data, total: data.length, page: 1, lastPage: 1 });
    }
    return Promise.resolve([]);
  });
}

function Harness({ initial }: { initial?: Partial<CharacterFormValues> }) {
  const [draft, setDraft] = useState<CharacterFormValues>(() => ({
    ...emptyCharacterFormValues(),
    ...initial,
  }));
  return (
    <>
      <SpellsStep value={draft} onChange={patch => setDraft(d => ({ ...d, ...patch }))} />
      <div data-testid="draft-spells">
        {draft.spells.map(s => `${s.level}:${s.name}:${s.prepared ?? ''}`).join(',')}
      </div>
      <div data-testid="draft-ability">{draft.spellcastingAbility}</div>
    </>
  );
}

function renderStep(initial?: Partial<CharacterFormValues>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<Harness initial={initial} />, { wrapper });
}

const spells = () => screen.getByTestId('draft-spells').textContent;

function scores(int: number) {
  return {
    strength: 10,
    dexterity: 10,
    constitution: 10,
    intelligence: int,
    wisdom: 10,
    charisma: 10,
  };
}

// A wizard with INT 16 (+3) prepares 1 + 3 = 4 level-1 spells.
const wizardDraft: Partial<CharacterFormValues> = {
  class: 'Wizard',
  spellcastingAbility: 'Intelligence',
  level: 1,
  abilityScores: scores(16),
};

// INT 12 (+1) → prepares 1 + 1 = 2 level-1 spells (cap below the 4 fixtures).
const wizardLowDraft: Partial<CharacterFormValues> = {
  class: 'Wizard',
  spellcastingAbility: 'Intelligence',
  level: 1,
  abilityScores: scores(12),
};

beforeEach(() => {
  mockApiFetch.mockReset();
});

describe('SpellsStep — spell selection', () => {
  it('shows cantrip + prepared-spell sections with the class allowance (prepared caster)', async () => {
    routeApiFetch([WIZARD]);
    renderStep(wizardDraft);
    expect(await screen.findByText(/cantrips/i)).toBeInTheDocument();
    // Prepared caster → "Prepared spells" label and 1 + INT(+3) = 4 allowed.
    expect(screen.getByText(/prepared spells/i)).toBeInTheDocument();
    expect(screen.getByText(/0 of 3 chosen/i)).toBeInTheDocument();
    expect(screen.getByText(/0 of 4 chosen/i)).toBeInTheDocument();
    // The spellcasting ability is affirmed onto the draft.
    expect(screen.getByTestId('draft-ability')).toHaveTextContent('Intelligence');
  });

  it('writes structured SpellEntry rows with prepared flag + catalog metadata', async () => {
    routeApiFetch([WIZARD]);
    const user = userEvent.setup();
    renderStep(wizardDraft);
    await screen.findByRole('checkbox', { name: 'Fire Bolt' });

    await user.click(screen.getByRole('checkbox', { name: 'Fire Bolt' }));
    await user.click(screen.getByRole('checkbox', { name: 'Magic Missile' }));
    // Cantrip → prepared false; leveled → prepared true.
    await waitFor(() => expect(spells()).toBe('0:Fire Bolt:false,1:Magic Missile:true'));
  });

  it('derives the material flag and links the catalog id', async () => {
    routeApiFetch([WIZARD]);
    const user = userEvent.setup();
    // The picker holds its own selection state, so a static value + onChange spy
    // captures exactly what gets written to the draft.
    const onChange = vi.fn();
    const value = { ...emptyCharacterFormValues(), ...wizardDraft };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SpellsStep value={value} onChange={onChange} />
      </QueryClientProvider>
    );
    await screen.findByRole('checkbox', { name: 'Mage Armor' });
    await user.click(screen.getByRole('checkbox', { name: 'Mage Armor' }));

    const lastSpells = () =>
      (onChange.mock.calls.at(-1)?.[0]?.spells ?? []) as CharacterFormValues['spells'];
    await waitFor(() => expect(lastSpells().some(s => s.name === 'Mage Armor')).toBe(true));
    const entry = lastSpells().find(s => s.name === 'Mage Armor')!;
    expect(entry.material).toBe(true);
    expect(entry.spellId).toMatch(/^[0-9a-f-]{36}$/);
    expect(entry.prepared).toBe(true);
  });

  it('enforces the cantrip cap', async () => {
    routeApiFetch([WIZARD]);
    const user = userEvent.setup();
    renderStep(wizardDraft);
    await screen.findByRole('checkbox', { name: 'Fire Bolt' });

    // 3 cantrips allowed — pick three.
    await user.click(screen.getByRole('checkbox', { name: 'Fire Bolt' }));
    await user.click(screen.getByRole('checkbox', { name: 'Mage Hand' }));
    await user.click(screen.getByRole('checkbox', { name: 'Light' }));
    // A fourth cantrip is blocked (the option is disabled at the cap).
    const fourth = screen.getByRole('checkbox', { name: 'Prestidigitation' });
    expect(fourth).toBeDisabled();
    await user.click(fourth);
    expect(fourth).not.toBeChecked();

    // Unchecking one frees a slot again.
    await user.click(screen.getByRole('checkbox', { name: 'Fire Bolt' }));
    expect(screen.getByRole('checkbox', { name: 'Prestidigitation' })).toBeEnabled();
  });

  it('uses the "Prepared spells" heading and the spellsKnown count for a spellsKnown class (VEG-707)', async () => {
    routeApiFetch([SORCERER]);
    renderStep({ class: 'Sorcerer', spellcastingAbility: 'Charisma', level: 1 });
    expect(await screen.findByText('Prepared spells (level 1)')).toBeInTheDocument();
    expect(screen.queryByText(/spells known/i)).toBeNull();
    expect(screen.getByText(/0 of 4 chosen/i)).toBeInTheDocument(); // 4 cantrips
    expect(screen.getByText(/0 of 2 chosen/i)).toBeInTheDocument(); // 2 known
  });

  it('shows a friendly note when the class learns no spells at level 1', async () => {
    const ranger: SrdClass = {
      ...SC_BASE,
      id: 'ranger',
      name: 'Ranger',
      spellcasting: { ability: 'Wisdom', spellsKnown: { 1: 0 } },
    };
    routeApiFetch([ranger]);
    renderStep({ class: 'Ranger', spellcastingAbility: 'Wisdom', level: 1 });
    expect(await screen.findByText(/learns no spells at level 1/i)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(spells()).toBe('');
  });

  it('enforces the leveled-spell cap and frees a slot on deselect', async () => {
    routeApiFetch([WIZARD]);
    const user = userEvent.setup();
    renderStep(wizardLowDraft); // 2 prepared allowed, 4 options
    await screen.findByRole('checkbox', { name: 'Magic Missile' });

    await user.click(screen.getByRole('checkbox', { name: 'Magic Missile' }));
    await user.click(screen.getByRole('checkbox', { name: 'Shield' }));
    await waitFor(() => expect(spells()).toBe('1:Magic Missile:true,1:Shield:true'));

    // Third leveled pick is blocked at the cap of 2.
    const third = screen.getByRole('checkbox', { name: 'Burning Hands' });
    expect(third).toBeDisabled();

    // Deselecting frees a slot and drops it from the draft.
    await user.click(screen.getByRole('checkbox', { name: 'Magic Missile' }));
    await waitFor(() => expect(spells()).toBe('1:Shield:true'));
    expect(screen.getByRole('checkbox', { name: 'Burning Hands' })).toBeEnabled();
  });

  it('caps prepared picks at the Prepared Spells column, not the INT modifier (VEG-626)', async () => {
    // INT 10 (+0): the old formula would allow 1; the column allows 4.
    const columnWizard: SrdClass = {
      ...WIZARD,
      spellcasting: { ability: 'Intelligence', cantripsKnown: { 1: 3 }, preparedSpells: { 1: 4 } },
    };
    const levelOne = ['Magic Missile', 'Shield', 'Burning Hands', 'Mage Armor', 'Sleep'];
    routeApiFetch([columnWizard], [spell('Fire Bolt', 0), ...levelOne.map(n => spell(n, 1))]);
    const user = userEvent.setup();
    renderStep({ ...wizardDraft, abilityScores: scores(10) });

    const prepared = await screen.findByRole('group', { name: /prepared spells/i });
    await within(prepared).findByRole('checkbox', { name: 'Sleep' });
    expect(within(prepared).getByText(/0 of 4 chosen/i)).toBeInTheDocument();

    for (const name of levelOne.slice(0, 4)) {
      await user.click(within(prepared).getByRole('checkbox', { name }));
    }
    await waitFor(() =>
      expect(spells()).toBe(
        '1:Magic Missile:true,1:Shield:true,1:Burning Hands:true,1:Mage Armor:true'
      )
    );

    // A fifth pick is blocked at the cap of 4.
    const fifth = within(prepared).getByRole('checkbox', { name: 'Sleep' });
    expect(fifth).toBeDisabled();
    await user.click(fifth);
    expect(fifth).not.toBeChecked();
  });

  it('reports completion via onValidChange once both allowances are met', async () => {
    // Minimal caster: 1 cantrip + 1 known spell (kept on the Wizard list so the
    // fixtures match the server class filter).
    const minimal: SrdClass = {
      ...SC_BASE,
      id: 'min',
      name: 'Wizard',
      spellcasting: { ability: 'Intelligence', cantripsKnown: { 1: 1 }, spellsKnown: { 1: 1 } },
    };
    routeApiFetch([minimal]);
    const user = userEvent.setup();
    const onValidChange = vi.fn();
    const value = {
      ...emptyCharacterFormValues(),
      class: 'Wizard',
      spellcastingAbility: 'Intelligence',
      level: 1,
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SpellsStep value={value} onChange={() => {}} onValidChange={onValidChange} />
      </QueryClientProvider>
    );
    await screen.findByRole('checkbox', { name: 'Fire Bolt' });
    await waitFor(() => expect(onValidChange).toHaveBeenLastCalledWith(false));

    await user.click(screen.getByRole('checkbox', { name: 'Fire Bolt' }));
    await user.click(screen.getByRole('checkbox', { name: 'Magic Missile' }));
    await waitFor(() => expect(onValidChange).toHaveBeenLastCalledWith(true));
  });

  it('restores prior picks from the draft on (re)mount without clobbering them', async () => {
    routeApiFetch([WIZARD]);
    const fireBolt = SPELLS.find(s => s.name === 'Fire Bolt')!;
    const magicMissile = SPELLS.find(s => s.name === 'Magic Missile')!;
    renderStep({
      ...wizardDraft,
      spells: [
        { level: 0, name: 'Fire Bolt', prepared: false, spellId: fireBolt.id },
        { level: 1, name: 'Magic Missile', prepared: true, spellId: magicMissile.id },
      ],
    });
    // The catalog loads and the restored ids light up their checkboxes…
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Fire Bolt' })).toBeChecked());
    expect(screen.getByRole('checkbox', { name: 'Magic Missile' })).toBeChecked();
    // …and the draft still holds them (the mount write didn't reset to []).
    expect(spells()).toContain('Fire Bolt');
    expect(spells()).toContain('Magic Missile');
  });

  it('surfaces an error state when the spell catalog fails to load', async () => {
    mockApiFetch.mockImplementation((path?: string) => {
      if (path === '/srd/classes') return Promise.resolve([WIZARD]);
      return Promise.reject(new Error('boom'));
    });
    renderStep(wizardDraft);
    expect(await screen.findByText(/couldn.t load spell options/i)).toBeInTheDocument();
  });
});

// VEG-524. The cantrip/prepared allowances the step writes into the draft come
// off the resolved class row, so a duplicate-named homebrew class shadowing the
// SRD one silently changes the budget. Every other fixture here uses a unique
// class name, so the resolver was never observed. Both orderings, because with
// one of them a name-based `.find` coincidentally agrees with the id.
describe.each([
  ['homebrew first', true],
  ['SRD first', false],
])('SpellsStep — duplicate class names, catalog %s (VEG-524)', (_label, homebrewFirst) => {
  // Same name as WIZARD, a deliberately different cantrip budget: 1, not 3.
  const HOMEBREW_WIZARD: SrdClass = {
    ...WIZARD,
    id: 'cls-hb-wizard',
    contentSource: 'homebrew',
    spellcasting: {
      ability: 'Intelligence',
      cantripsKnown: { 1: 1 },
      preparedFormula: 'level + intelligence modifier',
    },
  };
  const catalog = homebrewFirst ? [HOMEBREW_WIZARD, WIZARD] : [WIZARD, HOMEBREW_WIZARD];

  it('uses the cantrip allowance of the class the stored id names', async () => {
    routeApiFetch(catalog);
    renderStep({ ...wizardDraft, classId: 'cls-hb-wizard' });
    expect(await screen.findByText(/0 of 1 chosen/i)).toBeInTheDocument();
  });

  it('uses the SRD allowance when the stored id names the SRD row', async () => {
    routeApiFetch(catalog);
    renderStep({ ...wizardDraft, classId: 'wizard' });
    expect(await screen.findByText(/0 of 3 chosen/i)).toBeInTheDocument();
  });

  // No id and two same-named rows: no class resolves, so the step offers no
  // spellcasting sections rather than a budget that may belong to the other row.
  it('offers no allowance when a colliding name has no stored id', async () => {
    routeApiFetch(catalog);
    renderStep({ ...wizardDraft, classId: '' });

    // See the EquipmentStep equivalent for why both lines are needed: the
    // expectation holds synchronously, and it is `waitFor` yielding timer time
    // plus `act` flushing the render that actually settles the query.
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalledWith('/srd/classes'));
    await act(async () => {});

    expect(screen.queryByText(/chosen/i)).toBeNull();
  });
});
