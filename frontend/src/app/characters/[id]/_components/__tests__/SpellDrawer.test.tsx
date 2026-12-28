import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { ApiError } from '@/lib/api';
import { useApiQuery } from '@/lib/query';
import type { Character, ClassSpellcasting, SpellEntry, SrdClass, SrdSpell } from '@/lib/types';
import { makeCharacter } from '@/test-utils/character';
import { renderWithQueryClient } from '@/test-utils/query';
import SpellDrawer from '../SpellDrawer';
import { CHARACTER_CONFLICT_MESSAGE } from '../useCharacterMutation';

const mockApiFetch = vi.fn();
const mockToastError = vi.fn();

vi.mock('@/lib/api', async () => ({
  ...(await vi.importActual<typeof import('@/lib/api')>('@/lib/api')),
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));
vi.mock('sonner', () => ({
  toast: { error: (...args: unknown[]) => mockToastError(...args), success: vi.fn() },
}));

function makeSpell(over: Partial<SrdSpell> & { name: string }): SrdSpell {
  return {
    id: `sp-${over.name.toLowerCase().replace(/\s+/g, '-')}`,
    level: 1,
    school: 'Evocation',
    castingTime: 'Action',
    range: 'Touch',
    components: 'V, S',
    duration: 'Instantaneous',
    description: `${over.name} rules text.`,
    classes: ['Cleric'],
    ritual: false,
    concentration: false,
    source: 'SRD 5.2.1',
    contentSource: 'srd',
    ...over,
  };
}

const outsideSpell = makeSpell({ name: 'Fireball', level: 3, classes: ['Wizard'] });

// Stub the catalog picker, whose debounced search has its own spec.
vi.mock('@/components/SrdSpellSearch', () => ({
  default: ({ onSelect }: { onSelect: (spell: SrdSpell) => void }) => (
    <button type="button" onClick={() => onSelect(outsideSpell)}>
      stub-pick-spell
    </button>
  ),
}));

// Deliberately out of name order, so the sort inside a group shows.
const CLASS_SPELLS: SrdSpell[] = [
  makeSpell({ name: 'Light', level: 0 }),
  makeSpell({ name: 'Guidance', level: 0, concentration: true }),
  makeSpell({
    name: 'Detect Magic',
    ritual: true,
    concentration: true,
    castingTime: 'Action or Ritual',
    range: 'Self',
  }),
  makeSpell({ name: 'Cure Wounds' }),
  makeSpell({ name: 'Bless', concentration: true, components: 'V, S, M', range: '30 feet' }),
  makeSpell({ name: 'Silence', level: 2, ritual: true, concentration: true }),
  makeSpell({ name: 'Augury', level: 2, ritual: true }),
];

function makeClass(over: Partial<ClassSpellcasting> = {}): SrdClass {
  return {
    id: 'cleric',
    name: 'Cleric',
    hitDie: 'd8',
    primaryAbilities: ['Wisdom'],
    savingThrows: [],
    armorProficiencies: [],
    weaponProficiencies: [],
    skillChoices: [],
    toolProficiencies: [],
    numSkillChoices: 0,
    features: [],
    source: 'SRD 5.2.1',
    contentSource: 'srd',
    spellcasting: {
      ability: 'Wisdom',
      cantripsKnown: { 3: 3 },
      preparedSpells: { 3: 6 },
      preparationChange: 'long-rest',
      ...over,
    },
  };
}

function entry(name: string, over: Partial<SpellEntry> = {}): SpellEntry {
  const spell = CLASS_SPELLS.find(s => s.name === name);
  return {
    level: spell?.level ?? 1,
    name,
    prepared: (over.level ?? spell?.level ?? 1) > 0,
    ...(spell ? { spellId: spell.id } : {}),
    ...over,
  };
}

/** What the fake API holds and how it answers. Each test adjusts it before rendering. */
interface Server {
  character: Character;
  classList: () => Promise<SrdSpell[]>;
  /** Answers by spell id: a row, null for the API's empty 200, or an error status. */
  lookups: Record<string, SrdSpell | number | null>;
  patch: (body: { spells: SpellEntry[]; expectedVersion: number }) => Promise<Character>;
}
let server: Server;

/** Stores a write the way the API does, bumping the version. */
function accept(body: { spells: SpellEntry[] }): Promise<Character> {
  server.character = {
    ...server.character,
    spells: body.spells,
    version: server.character.version + 1,
  };
  return Promise.resolve(server.character);
}

function respond(path: string, init?: RequestInit): Promise<unknown> {
  if (path === '/characters/char-1') {
    return init?.method === 'PATCH'
      ? server.patch(JSON.parse(init.body as string))
      : Promise.resolve(server.character);
  }
  if (path.startsWith('/srd/spells?class=')) {
    return server.classList().then(data => ({ data, total: data.length, page: 1, lastPage: 1 }));
  }
  const id = path.replace('/srd/spells/', '');
  const found = id in server.lookups ? server.lookups[id] : 404;
  return typeof found === 'number'
    ? Promise.reject(new ApiError(found, `status ${found}`))
    : Promise.resolve(found);
}

const patches = () =>
  mockApiFetch.mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')
    .map(([path, init]) => ({
      path: path as string,
      body: JSON.parse((init as RequestInit).body as string) as {
        spells: SpellEntry[];
        expectedVersion: number;
      },
    }));
const requests = (prefix: string) =>
  mockApiFetch.mock.calls.map(([path]) => path as string).filter(path => path.startsWith(prefix));

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const onClose = vi.fn();

/** Reads the character from the query cache, as the page does, and owns the open state. */
function Harness({ classData }: { classData: SrdClass }) {
  const { data } = useApiQuery<Character>('/characters/char-1');
  const [open, setOpen] = useState(true);
  if (!data) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        reopen
      </button>
      <SpellDrawer
        character={data}
        classData={classData}
        maxLevel={2}
        open={open}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
      />
    </>
  );
}

async function renderDrawer(spells: SpellEntry[] = [], classData: SrdClass = makeClass()) {
  server.character = { ...server.character, spells };
  const view = renderWithQueryClient(<Harness classData={classData} />);
  await advance(50);
  return view;
}

const row = (name: string) => screen.getByTestId(`drawer-spell-${name}`);
const toggle = (name: string) => screen.getByRole('button', { name: `Toggle ${name}` });
const chip = (name: string) => screen.getByRole('button', { name, pressed: false });
/** The spell names shown, in order, within an element or the whole drawer. */
const shownSpells = (within_: HTMLElement = screen.getByTestId('spell-drawer')) =>
  within(within_)
    .queryAllByTestId(/^drawer-spell-/)
    .map(el => el.getAttribute('data-testid')!.replace('drawer-spell-', ''));
const groups = () =>
  screen.queryAllByTestId(/^spell-group-/).map(el => ({
    id: el.getAttribute('data-testid')!.replace('spell-group-', ''),
    heading: within(el).getAllByRole('heading')[0].textContent,
    spells: shownSpells(el),
  }));

beforeEach(() => {
  vi.useFakeTimers();
  onClose.mockReset();
  mockToastError.mockReset();
  mockApiFetch.mockReset();
  mockApiFetch.mockImplementation(respond);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  server = {
    character: makeCharacter({
      class: 'Cleric',
      level: 3,
      spellcastingAbility: 'Wisdom',
      version: 7,
    }),
    classList: () => Promise.resolve(CLASS_SPELLS),
    lookups: {},
    patch: accept,
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('SpellDrawer list (VEG-711)', () => {
  it('requests the class list up to the ceiling, and nothing while closed', async () => {
    renderWithQueryClient(
      <SpellDrawer
        character={server.character}
        classData={makeClass()}
        maxLevel={2}
        open={false}
        onClose={onClose}
      />
    );
    await advance(50);
    expect(screen.queryByTestId('spell-drawer')).toBeNull();
    expect(mockApiFetch).not.toHaveBeenCalled();

    await renderDrawer();
    expect(requests('/srd/spells')).toEqual([
      '/srd/spells?class=Cleric&maxLevel=2&limit=100&page=1',
    ]);
  });

  it('orders the groups and sorts each one by name', async () => {
    await renderDrawer([entry('Cure Wounds', { alwaysPrepared: true })]);
    expect(groups()).toEqual([
      { id: 'always', heading: 'Always prepared', spells: ['Cure Wounds'] },
      { id: 'cantrips', heading: 'Cantrips', spells: ['Guidance', 'Light'] },
      { id: 'level-1', heading: 'Level 1', spells: ['Bless', 'Detect Magic'] },
      { id: 'level-2', heading: 'Level 2', spells: ['Augury', 'Silence'] },
    ]);
  });

  it('says the list is loading and already shows the spells on the character', async () => {
    server.classList = () => new Promise(() => {});
    await renderDrawer([entry('Bless')]);
    expect(screen.getByText('Loading the Cleric spell list…')).toBeInTheDocument();
    expect(shownSpells()).toEqual(['Bless']);
    // A lookup would race the list, which may carry the spell.
    expect(requests('/srd/spells/')).toEqual([]);
  });

  it('says so when the class has no spells and the character has none', async () => {
    server.classList = () => Promise.resolve([]);
    await renderDrawer();
    expect(screen.getByText('No spells on the Cleric list at your level.')).toBeInTheDocument();
  });

  it('shows casting time, range and the C, R and M flags', async () => {
    await renderDrawer();
    const bless = within(row('Bless'));
    expect(bless.getByText('30 feet')).toBeInTheDocument();
    expect(bless.getByTestId('flag-concentration')).toBeInTheDocument();
    expect(bless.getByTestId('flag-material')).toBeInTheDocument();
    expect(bless.queryByTestId('flag-ritual')).toBeNull();
    const detect = within(row('Detect Magic'));
    expect(detect.getByText('Action or Ritual')).toBeInTheDocument();
    expect(detect.getByTestId('flag-ritual')).toBeInTheDocument();
    expect(detect.queryByTestId('flag-material')).toBeNull();
  });

  it('lists an entry the class list lacks in its level group', async () => {
    await renderDrawer([
      entry('Moonlit Ward', { castingTime: 'Reaction', range: '10 feet', ritual: true }),
    ]);
    const group = screen.getByTestId('spell-group-level-1');
    expect(shownSpells(group)).toEqual(['Bless', 'Cure Wounds', 'Detect Magic', 'Moonlit Ward']);
    expect(within(row('Moonlit Ward')).getByText('Reaction')).toBeInTheDocument();
    expect(within(row('Moonlit Ward')).getByTestId('flag-ritual')).toBeInTheDocument();
    // An entry typed by hand has no link to look up.
    expect(requests('/srd/spells/')).toEqual([]);
    expect(screen.queryByText('Not in catalog')).toBeNull();
  });

  it('tags a linked entry whose lookup finds nothing or is a 404, and no other', async () => {
    server.lookups = {
      gone: 404,
      // `apiFetch` turns the API's 200 with an empty body into null.
      empty: null,
      flaky: 500,
      [outsideSpell.id]: outsideSpell,
    };
    await renderDrawer([
      entry('Bless'),
      entry('Lost Spell', { spellId: 'gone' }),
      entry('Empty Spell', { spellId: 'empty' }),
      entry('Flaky Spell', { spellId: 'flaky' }),
      entry('Fireball', { level: 3, spellId: outsideSpell.id }),
    ]);
    // Bless is on the class list, so it needs no lookup.
    expect(requests('/srd/spells/').sort()).toEqual([
      '/srd/spells/empty',
      '/srd/spells/flaky',
      '/srd/spells/gone',
      '/srd/spells/sp-fireball',
    ]);
    expect(within(row('Lost Spell')).getByText('Not in catalog')).toBeInTheDocument();
    expect(within(row('Empty Spell')).getByText('Not in catalog')).toBeInTheDocument();
    expect(screen.getAllByText('Not in catalog')).toHaveLength(2);
  });

  it('pins each group heading over the top padding of the drawer body', async () => {
    await renderDrawer();
    // The body pads its top by 1rem, and a heading stuck at 0 leaves that strip open.
    const heading = screen.getByRole('heading', { name: 'Level 1' });
    expect(heading).toHaveClass('sticky', '-top-4', 'bg-white', 'dark:bg-gray-800');
  });

  it('looks a repeated spell id up once', async () => {
    server.lookups = { [outsideSpell.id]: outsideSpell };
    await renderDrawer([
      entry('Fireball', { level: 3, spellId: outsideSpell.id }),
      entry('Fireball', { level: 3, spellId: outsideSpell.id }),
    ]);
    expect(requests('/srd/spells/')).toEqual(['/srd/spells/sp-fireball']);
    expect(shownSpells(screen.getByTestId('spell-group-level-3'))).toEqual([
      'Fireball',
      'Fireball',
    ]);
  });

  it('unfolds the catalog text for a class spell and folds it again', async () => {
    await renderDrawer();
    const name = screen.getByRole('button', { name: 'Show Bless details' });
    expect(name).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Bless rules text.')).toBeNull();

    fireEvent.click(name);
    expect(name).toHaveAttribute('aria-expanded', 'true');
    expect(within(row('Bless')).getByText('Bless rules text.')).toBeInTheDocument();

    fireEvent.click(name);
    expect(screen.queryByText('Bless rules text.')).toBeNull();
  });

  it('unfolds the looked-up text for a spell outside the class list', async () => {
    server.lookups = { [outsideSpell.id]: outsideSpell };
    await renderDrawer([entry('Fireball', { level: 3, spellId: outsideSpell.id })]);
    fireEvent.click(screen.getByRole('button', { name: 'Show Fireball details' }));
    expect(screen.getByText('Fireball rules text.')).toBeInTheDocument();
  });

  it('unfolds the stored fields for an entry typed by hand', async () => {
    await renderDrawer([
      entry('Moonlit Ward', { castingTime: 'Reaction', notes: 'From a shrine' }),
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Show Moonlit Ward details' }));
    const details = within(row('Moonlit Ward'));
    expect(details.getByText('From a shrine')).toBeInTheDocument();
    expect(details.getAllByText('Reaction')).toHaveLength(2);
  });

  it('keeps the right entry unfolded when an earlier one is removed', async () => {
    await renderDrawer([entry('Ash Veil'), entry('Moonlit Ward', { notes: 'From a shrine' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Show Moonlit Ward details' }));
    fireEvent.click(toggle('Ash Veil'));
    expect(screen.queryByTestId('drawer-spell-Ash Veil')).toBeNull();
    expect(screen.getByText('From a shrine')).toBeInTheDocument();
  });
});

describe('SpellDrawer header (VEG-711)', () => {
  it.each([
    ['long-rest', 'Change your prepared spells when you finish a long rest'],
    ['long-rest-one', 'Replace one prepared spell when you finish a long rest'],
    ['level-up', 'Replace one prepared spell when you gain a level'],
  ] as const)('states the %s rule', async (preparationChange, line) => {
    await renderDrawer([], makeClass({ preparationChange }));
    expect(screen.getByTestId('preparation-change-rule')).toHaveTextContent(line);
  });

  it('has no rule line for a class without the field', async () => {
    await renderDrawer([], makeClass({ preparationChange: undefined }));
    expect(screen.getByRole('heading', { name: 'Cleric' })).toBeInTheDocument();
    expect(screen.queryByTestId('preparation-change-rule')).toBeNull();
  });

  it('counts held against allowed and leaves always-prepared spells out', async () => {
    await renderDrawer([
      entry('Light'),
      entry('Bless'),
      entry('Augury', { prepared: false, notes: 'later' }),
      entry('Cure Wounds', { alwaysPrepared: true }),
    ]);
    expect(screen.getByTestId('drawer-cantrip-count')).toHaveTextContent('Cantrips 1 / 3');
    expect(screen.getByTestId('drawer-prepared-count')).toHaveTextContent('Prepared 1 / 6');
    expect(screen.getByTestId('drawer-prepared-count')).not.toHaveClass('text-amber-600');
  });

  it('turns a count over its limit amber and leaves the toggles working', async () => {
    await renderDrawer(
      [entry('Bless')],
      makeClass({ preparedSpells: { 3: 1 }, cantripsKnown: { 3: 0 } })
    );
    fireEvent.click(toggle('Cure Wounds'));
    fireEvent.click(toggle('Light'));

    expect(screen.getByTestId('drawer-prepared-count')).toHaveTextContent('Prepared 2 / 1');
    expect(screen.getByTestId('drawer-prepared-count')).toHaveClass('text-amber-600');
    expect(screen.getByTestId('drawer-cantrip-count')).toHaveTextContent('Cantrips 1 / 0');
    expect(screen.getByTestId('drawer-cantrip-count')).toHaveClass('text-amber-600');

    expect(toggle('Augury')).toBeEnabled();
    fireEvent.click(toggle('Augury'));
    expect(screen.getByTestId('drawer-prepared-count')).toHaveTextContent('Prepared 3 / 1');
  });
});

describe('SpellDrawer filters (VEG-711)', () => {
  const filterByName = (value: string) =>
    fireEvent.change(screen.getByLabelText('Filter spells by name'), { target: { value } });

  it('filters by name, ignoring case, and hides the empty groups', async () => {
    await renderDrawer();
    filterByName(' LIGHT ');
    expect(groups()).toEqual([{ id: 'cantrips', heading: 'Cantrips', spells: ['Light'] }]);
  });

  it('offers one level chip per level present', async () => {
    await renderDrawer([entry('Moonlit Ward', { level: 5 })]);
    const names = screen
      .getAllByRole('button', { pressed: false })
      .map(b => b.textContent)
      .filter(Boolean);
    expect(names).toEqual([
      'Cantrips',
      'Level 1',
      'Level 2',
      'Level 5',
      'Ritual',
      'Concentration',
      'Prepared only',
    ]);
  });

  it.each([
    ['Cantrips', ['Guidance', 'Light']],
    ['Level 1', ['Bless', 'Cure Wounds', 'Detect Magic']],
    ['Level 2', ['Augury', 'Silence']],
    ['Ritual', ['Detect Magic', 'Augury', 'Silence']],
    ['Concentration', ['Guidance', 'Bless', 'Detect Magic', 'Silence']],
    ['Prepared only', ['Light', 'Bless']],
  ])('filters by the %s chip, and a second click clears it', async (name, expected) => {
    await renderDrawer([entry('Light'), entry('Bless')]);
    const button = chip(name);
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(shownSpells()).toEqual(expected);

    fireEvent.click(button);
    expect(shownSpells()).toHaveLength(CLASS_SPELLS.length);
  });

  it('adds levels together and narrows by the other chips', async () => {
    await renderDrawer();
    fireEvent.click(chip('Level 1'));
    fireEvent.click(chip('Ritual'));
    expect(shownSpells()).toEqual(['Detect Magic']);
    fireEvent.click(chip('Level 2'));
    expect(shownSpells()).toEqual(['Detect Magic', 'Augury', 'Silence']);
  });

  it('reads the flags of an entry the class list lacks from the entry', async () => {
    await renderDrawer([entry('Moonlit Ward', { ritual: true })]);
    fireEvent.click(chip('Ritual'));
    expect(shownSpells()).toContain('Moonlit Ward');
  });

  it('keeps an always-prepared spell under "Prepared only"', async () => {
    await renderDrawer([entry('Cure Wounds', { alwaysPrepared: true })]);
    fireEvent.click(chip('Prepared only'));
    expect(shownSpells()).toEqual(['Cure Wounds']);
  });

  it('says so when the filters hide every row', async () => {
    await renderDrawer();
    filterByName('zzz');
    expect(groups()).toEqual([]);
    expect(screen.getByText('No spells match these filters.')).toBeInTheDocument();
  });

  it('drops a level filter whose last spell is gone', async () => {
    await renderDrawer([entry('Moonlit Ward', { level: 5 })]);
    fireEvent.click(chip('Level 5'));
    expect(shownSpells()).toEqual(['Moonlit Ward']);
    fireEvent.click(toggle('Moonlit Ward'));
    expect(shownSpells()).toHaveLength(CLASS_SPELLS.length);
  });

  it('starts with no filters when the drawer opens again', async () => {
    await renderDrawer();
    filterByName('light');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'reopen' }));
    expect(screen.getByLabelText('Filter spells by name')).toHaveValue('');
    expect(shownSpells()).toHaveLength(CLASS_SPELLS.length);
  });
});

describe('SpellDrawer toggles (VEG-711)', () => {
  it('sends one PATCH with the new entry prepared', async () => {
    await renderDrawer();
    expect(toggle('Bless')).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle('Bless'));
    expect(toggle('Bless')).toHaveAttribute('aria-pressed', 'true');
    await advance(399);
    expect(patches()).toEqual([]);
    await advance(1);

    expect(patches()).toEqual([
      {
        path: '/characters/char-1',
        body: {
          spells: [
            {
              level: 1,
              name: 'Bless',
              prepared: true,
              castingTime: 'Action',
              range: '30 feet',
              concentration: true,
              ritual: false,
              material: true,
              spellId: 'sp-bless',
            },
          ],
          expectedVersion: 7,
        },
      },
    ]);
  });

  it('makes one PATCH carrying several quick toggles', async () => {
    await renderDrawer([entry('Light')]);
    // One act, so every click lands before the drawer renders again.
    act(() => {
      toggle('Light').click();
      toggle('Bless').click();
      toggle('Cure Wounds').click();
      toggle('Silence').click();
    });
    await advance(400);
    expect(patches()).toHaveLength(1);
    expect(patches()[0].body.spells.map(s => s.name)).toEqual(['Bless', 'Cure Wounds', 'Silence']);
  });

  it('removes the right entries when quick toggles shift the indexes', async () => {
    await renderDrawer([entry('Ash Veil'), entry('Moonlit Ward'), entry('Bless'), entry('Zeal')]);
    act(() => {
      toggle('Ash Veil').click();
      toggle('Moonlit Ward').click();
      toggle('Bless').click();
    });
    await advance(400);
    expect(patches()[0].body.spells.map(s => s.name)).toEqual(['Zeal']);
  });

  it('stays usable while a write is in flight and sends the rest after it', async () => {
    let finish: () => void = () => {};
    server.patch = body =>
      new Promise(resolve => {
        finish = () => resolve(accept(body));
      });
    await renderDrawer();
    fireEvent.click(toggle('Bless'));
    await advance(400);
    expect(screen.getByTestId('drawer-save-state')).toHaveTextContent('Saving…');
    expect(toggle('Augury')).toBeEnabled();
    fireEvent.click(toggle('Augury'));
    await act(async () => finish());

    expect(patches()).toHaveLength(2);
    expect(patches()[1].body.expectedVersion).toBe(8);
    expect(patches()[1].body.spells.map(s => s.name)).toEqual(['Bless', 'Augury']);
    await act(async () => finish());
    expect(screen.getByTestId('drawer-save-state')).toHaveTextContent('Saved');
  });

  it('removes the entry when toggled off', async () => {
    await renderDrawer([entry('Bless'), entry('Augury')]);
    fireEvent.click(toggle('Bless'));
    await advance(400);
    expect(patches()[0].body.spells).toEqual([entry('Augury')]);
    expect(toggle('Bless')).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps an entry with notes unprepared, and prepares it again', async () => {
    const ward = entry('Moonlit Ward', { notes: 'From a shrine' });
    await renderDrawer([ward]);
    fireEvent.click(toggle('Moonlit Ward'));
    await advance(400);
    expect(patches()[0].body.spells).toEqual([{ ...ward, prepared: false }]);
    expect(toggle('Moonlit Ward')).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(toggle('Moonlit Ward'));
    await advance(400);
    expect(patches()[1].body.spells).toEqual([{ ...ward, prepared: true }]);
  });

  it('turns a cantrip on and off by its presence', async () => {
    await renderDrawer();
    fireEvent.click(toggle('Light'));
    expect(toggle('Light')).toHaveAttribute('aria-pressed', 'true');
    await advance(400);
    expect(patches()[0].body.spells).toMatchObject([{ name: 'Light', level: 0, prepared: false }]);

    fireEvent.click(toggle('Light'));
    expect(toggle('Light')).toHaveAttribute('aria-pressed', 'false');
    await advance(400);
    expect(patches()[1].body.spells).toEqual([]);
  });
});

describe('SpellDrawer for a class with a spellbook (VEG-711)', () => {
  const bookClass = () =>
    makeClass({ spellbook: { initial: 6, perLevel: 2, ritualCasting: true } });

  it('keeps a leveled spell in the book when toggled off, and prepares it again', async () => {
    await renderDrawer([entry('Bless'), entry('Moonlit Ward')], bookClass());
    for (const name of ['Bless', 'Moonlit Ward']) {
      toggle(name).focus();
      fireEvent.click(toggle(name));
      expect(toggle(name)).toHaveAttribute('aria-pressed', 'false');
      // The row stays, so focus does too.
      expect(document.activeElement).toBe(toggle(name));
    }
    expect(screen.getByTestId('drawer-prepared-count')).toHaveTextContent('Prepared 0 / 6');
    await advance(400);
    expect(patches()[0].body.spells).toEqual([
      entry('Bless', { prepared: false }),
      entry('Moonlit Ward', { prepared: false }),
    ]);

    fireEvent.click(toggle('Bless'));
    await advance(400);
    expect(patches()[1].body.spells).toEqual([
      entry('Bless'),
      entry('Moonlit Ward', { prepared: false }),
    ]);
  });

  it('still removes a cantrip, which is not in the book', async () => {
    await renderDrawer([entry('Light'), entry('Bless')], bookClass());
    fireEvent.click(toggle('Light'));
    await advance(400);
    expect(patches()[0].body.spells).toEqual([entry('Bless')]);
  });
});

describe('SpellDrawer always prepared (VEG-711)', () => {
  const openMenu = (name: string) =>
    fireEvent.click(screen.getByRole('button', { name: `Options for ${name}` }));

  it('offers the row menu only for a spell the character has', async () => {
    await renderDrawer([entry('Bless')]);
    expect(screen.getByRole('button', { name: 'Options for Bless' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Options for Augury' })).toBeNull();
  });

  it('marks a spell always prepared: both flags, its group, and out of the count', async () => {
    await renderDrawer([entry('Bless'), entry('Augury')]);
    expect(screen.getByTestId('drawer-prepared-count')).toHaveTextContent('Prepared 2 / 6');
    openMenu('Bless');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark always prepared' }));

    expect(groups()[0]).toEqual({ id: 'always', heading: 'Always prepared', spells: ['Bless'] });
    expect(screen.getByTestId('drawer-prepared-count')).toHaveTextContent('Prepared 1 / 6');
    await advance(400);
    expect(patches()[0].body.spells).toEqual([
      { ...entry('Bless'), prepared: true, alwaysPrepared: true },
      entry('Augury'),
    ]);
  });

  it('removes the mark and leaves the spell prepared', async () => {
    await renderDrawer([entry('Bless', { alwaysPrepared: true })]);
    openMenu('Bless');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove always prepared' }));

    expect(groups()[0].id).toBe('cantrips');
    expect(toggle('Bless')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('drawer-prepared-count')).toHaveTextContent('Prepared 1 / 6');
    await advance(400);
    expect(patches()[0].body.spells).toEqual([entry('Bless')]);
  });

  it('shows a lock in place of the toggle', async () => {
    await renderDrawer([entry('Bless', { alwaysPrepared: true })]);
    expect(within(row('Bless')).getByLabelText('Always prepared')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Toggle Bless' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Always prepared' })).toBeNull();
  });

  it('closes only the menu on Escape', async () => {
    await renderDrawer([entry('Bless')]);
    openMenu('Bless');
    fireEvent.keyDown(screen.getByRole('menuitem'), { key: 'Escape' });
    await advance(0);
    expect(screen.queryByRole('menuitem')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('SpellDrawer keyboard focus (VEG-711)', () => {
  /** Opens a row's menu, which focuses its item, and picks that item. */
  function pickFromMenu(trigger: HTMLElement, item: string) {
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole('menuitem', { name: item })).toHaveFocus();
    fireEvent.click(screen.getByRole('menuitem', { name: item }));
  }
  const options = (name: string, group: string) =>
    within(screen.getByTestId(`spell-group-${group}`)).getByRole('button', {
      name: `Options for ${name}`,
    });
  function toggleByKeyboard(name: string) {
    toggle(name).focus();
    fireEvent.click(toggle(name));
  }

  it('follows a spell into the Always prepared group and back', async () => {
    await renderDrawer([entry('Bless'), entry('Cure Wounds')]);
    pickFromMenu(options('Bless', 'level-1'), 'Mark always prepared');
    expect(document.activeElement).toBe(options('Bless', 'always'));

    pickFromMenu(options('Bless', 'always'), 'Remove always prepared');
    expect(document.activeElement).toBe(options('Bless', 'level-1'));
  });

  it('follows a spell typed by hand', async () => {
    await renderDrawer([entry('Ash Veil'), entry('Moonlit Ward')]);
    pickFromMenu(options('Moonlit Ward', 'level-1'), 'Mark always prepared');
    expect(document.activeElement).toBe(options('Moonlit Ward', 'always'));
  });

  it('follows the moved copy when the character holds the spell twice', async () => {
    server.lookups = { [outsideSpell.id]: outsideSpell };
    const fireball = entry('Fireball', { level: 3, spellId: outsideSpell.id });
    await renderDrawer([fireball, { ...fireball, alwaysPrepared: true }]);
    pickFromMenu(options('Fireball', 'always'), 'Remove always prepared');
    expect(screen.getByTestId('spell-group-level-3')).toContainElement(
      document.activeElement as HTMLElement
    );
  });

  it('goes to the name filter when a toggle removes the row', async () => {
    await renderDrawer([entry('Moonlit Ward')]);
    toggleByKeyboard('Moonlit Ward');
    expect(screen.queryByTestId('drawer-spell-Moonlit Ward')).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('Filter spells by name'));
  });

  it('goes to the name filter when the last row of all is removed', async () => {
    server.classList = () => Promise.resolve([]);
    await renderDrawer([entry('Moonlit Ward')]);
    toggleByKeyboard('Moonlit Ward');
    expect(screen.getByText('No spells on the Cleric list at your level.')).toBeInTheDocument();
    expect(screen.queryByText('No spells match these filters.')).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('Filter spells by name'));
  });

  it('goes to the name filter when "Prepared only" hides the row', async () => {
    await renderDrawer([entry('Bless'), entry('Augury')]);
    fireEvent.click(chip('Prepared only'));
    toggleByKeyboard('Bless');
    expect(document.activeElement).toBe(screen.getByLabelText('Filter spells by name'));
  });

  it('stays on the toggle while its row stays', async () => {
    await renderDrawer([entry('Bless')]);
    toggleByKeyboard('Bless');
    expect(document.activeElement).toBe(toggle('Bless'));
  });

  it('leaves focus alone when the toggle never had it', async () => {
    // Safari does not focus a button on click, and focusing the filter there
    // would open the on-screen keyboard.
    await renderDrawer([entry('Moonlit Ward')]);
    const close = screen.getByRole('button', { name: 'Close' });
    expect(close).toHaveFocus();
    fireEvent.click(toggle('Moonlit Ward'));
    expect(document.activeElement).toBe(close);
  });
});

describe('SpellDrawer failures (VEG-711)', () => {
  it('shows a failed list with a retry and keeps the character spells toggleable', async () => {
    server.classList = () => Promise.reject(new ApiError(500, 'boom'));
    server.lookups = { 'sp-bless': 500 };
    await renderDrawer([entry('Bless'), entry('Augury', { notes: 'omens' })]);

    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load the Cleric spell list.");
    expect(shownSpells()).toEqual(['Bless', 'Augury']);
    fireEvent.click(toggle('Bless'));
    await advance(400);
    expect(patches()[0].body.spells.map(s => s.name)).toEqual(['Augury']);

    server.classList = () => Promise.resolve(CLASS_SPELLS);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    // The character's spells stay in view while the list loads again.
    expect(shownSpells()).toContain('Augury');
    await advance(50);
    expect(requests('/srd/spells?class=')).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(shownSpells()).toHaveLength(CLASS_SPELLS.length);
  });

  it('shows "Not saved" after a failed write and sends it again on retry', async () => {
    server.patch = () => Promise.reject(new ApiError(500, 'boom'));
    await renderDrawer();
    expect(screen.getByTestId('drawer-save-state')).toBeEmptyDOMElement();
    fireEvent.click(toggle('Bless'));
    await advance(400);
    expect(screen.getByTestId('drawer-save-state')).toHaveTextContent('Not saved');
    expect(toggle('Bless')).toHaveAttribute('aria-pressed', 'true');

    server.patch = accept;
    fireEvent.click(screen.getByRole('button', { name: 'Retry save' }));
    await advance(0);
    expect(patches()).toHaveLength(2);
    expect(patches()[1]).toEqual(patches()[0]);
    expect(screen.getByTestId('drawer-save-state')).toHaveTextContent('Saved');
    expect(screen.queryByRole('button', { name: 'Retry save' })).toBeNull();
  });

  it('resets to the reloaded spells on a 409 and stays open', async () => {
    server.patch = () => {
      // Another tab wrote first.
      server.character = { ...server.character, version: 12, spells: [entry('Augury')] };
      return Promise.reject(new ApiError(409, 'Version conflict'));
    };
    await renderDrawer([entry('Cure Wounds')]);
    fireEvent.click(toggle('Bless'));
    await advance(450);

    expect(mockToastError).toHaveBeenCalledWith(CHARACTER_CONFLICT_MESSAGE);
    expect(onClose).not.toHaveBeenCalled();
    expect(toggle('Bless')).toHaveAttribute('aria-pressed', 'false');
    expect(toggle('Cure Wounds')).toHaveAttribute('aria-pressed', 'false');
    expect(toggle('Augury')).toHaveAttribute('aria-pressed', 'true');

    server.patch = accept;
    fireEvent.click(toggle('Bless'));
    await advance(400);
    expect(patches()[1].body.expectedVersion).toBe(12);
  });
});

describe('SpellDrawer adding from outside the list (VEG-711)', () => {
  it('adds a catalog pick as a prepared linked entry', async () => {
    server.lookups = { [outsideSpell.id]: outsideSpell };
    await renderDrawer();
    expect(
      screen.getByRole('heading', { name: 'Add a spell from outside the class list' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'stub-pick-spell' }));
    await advance(400);
    expect(shownSpells(screen.getByTestId('spell-group-level-3'))).toEqual(['Fireball']);
    expect(patches()[0].body.spells).toMatchObject([
      { name: 'Fireball', level: 3, prepared: true, spellId: outsideSpell.id },
    ]);
  });

  it('links an entry typed by hand when the search picks the same spell', async () => {
    server.lookups = { [outsideSpell.id]: outsideSpell };
    await renderDrawer([entry('Fireball', { level: 3, notes: 'From a scroll' })]);
    fireEvent.click(screen.getByRole('button', { name: 'stub-pick-spell' }));
    await advance(400);
    expect(patches()[0].body.spells).toEqual([
      {
        level: 3,
        name: 'Fireball',
        prepared: true,
        castingTime: 'Action',
        range: 'Touch',
        concentration: false,
        ritual: false,
        material: false,
        spellId: outsideSpell.id,
        notes: 'From a scroll',
      },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Show Fireball details' }));
    expect(screen.getByText('Fireball rules text.')).toBeInTheDocument();
  });

  it('adds a typed name as an unlinked entry', async () => {
    await renderDrawer([entry('Bless')]);
    fireEvent.change(screen.getByLabelText('New spell name'), {
      target: { value: 'Moonlit Ward' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add spell' }));
    await advance(400);
    expect(patches()[0].body.spells).toEqual([
      entry('Bless'),
      { level: 1, name: 'Moonlit Ward', prepared: true },
    ]);
  });

  it('keeps the form enabled while a write is in flight', async () => {
    server.patch = () => new Promise(() => {});
    await renderDrawer();
    fireEvent.click(toggle('Bless'));
    await advance(400);
    expect(screen.getByLabelText('New spell name')).toBeEnabled();
  });
});

describe('SpellDrawer closing (VEG-711)', () => {
  const closeButton = () => screen.getByRole('button', { name: 'Close' });
  const confirmDialog = () => screen.queryByRole('dialog', { name: 'Discard unsaved spells?' });
  const pressEscape = () => fireEvent.keyDown(document.body, { key: 'Escape' });

  /** Fails one write, then tries to close, which leaves the confirm open. */
  async function closeWithFailedWrite() {
    server.patch = () => Promise.reject(new ApiError(500, 'boom'));
    await renderDrawer();
    fireEvent.click(toggle('Bless'));
    await advance(400);
    fireEvent.click(closeButton());
    await advance(0);
    expect(confirmDialog()).toHaveAccessibleDescription(
      'Your latest spell changes could not be saved. Closing now discards them.'
    );
    expect(onClose).not.toHaveBeenCalled();
  }

  it.each([
    ['the close button', () => fireEvent.click(closeButton())],
    ['Escape', pressEscape],
    ['the backdrop', () => fireEvent.mouseDown(screen.getByTestId('spell-drawer'))],
  ])('closes a clean drawer from %s without a write', async (_label, close) => {
    await renderDrawer();
    close();
    await advance(0);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('spell-drawer')).toBeNull();
    expect(patches()).toEqual([]);
  });

  it('sends a pending change at once and closes when it lands', async () => {
    let finish: () => void = () => {};
    server.patch = body =>
      new Promise(resolve => {
        finish = () => resolve(accept(body));
      });
    await renderDrawer();
    fireEvent.click(toggle('Bless'));
    fireEvent.click(closeButton());
    // A second attempt while the first one waits changes nothing.
    pressEscape();
    await advance(0);
    expect(patches()).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => finish());
    expect(onClose).toHaveBeenCalledTimes(1);
    await advance(1000);
    expect(patches()).toHaveLength(1);
  });

  it('closes again after a reopen', async () => {
    await renderDrawer();
    fireEvent.click(closeButton());
    await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'reopen' }));
    fireEvent.click(closeButton());
    await advance(0);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('returns to the working copy when the discard is cancelled', async () => {
    await closeWithFailedWrite();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(confirmDialog()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(toggle('Bless')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('drawer-save-state')).toHaveTextContent('Not saved');
  });

  it('drops the working copy and closes when the discard is confirmed', async () => {
    await closeWithFailedWrite();
    const sent = patches().length;
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    await advance(5000);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('spell-drawer')).toBeNull();
    expect(confirmDialog()).toBeNull();
    expect(patches()).toHaveLength(sent);

    fireEvent.click(screen.getByRole('button', { name: 'reopen' }));
    expect(toggle('Bless')).toHaveAttribute('aria-pressed', 'false');
  });

  describe('while a save hangs', () => {
    const LIMIT_MS = 8000;
    const pendingDialog = () => screen.queryByRole('dialog', { name: 'Still saving your spells' });
    const saveState = () => screen.getByTestId('drawer-save-state');
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

    /** Starts a write the test settles by hand, then asks to close. */
    async function closeDuringWrite() {
      let land: () => void = () => {};
      let fail: () => void = () => {};
      server.patch = body =>
        new Promise((resolve, reject) => {
          land = () => resolve(accept(body));
          fail = () => reject(new ApiError(500, 'boom'));
        });
      const view = await renderDrawer();
      fireEvent.click(toggle('Bless'));
      await advance(400);
      const set = vi.spyOn(globalThis, 'setTimeout');
      const clear = vi.spyOn(globalThis, 'clearTimeout');
      fireEvent.click(closeButton());
      const index = set.mock.calls.findIndex(([, ms]) => ms === LIMIT_MS);
      return {
        view,
        clear,
        timer: set.mock.results[index]?.value,
        land: () => act(async () => land()),
        fail: () => act(async () => fail()),
      };
    }

    /** As above, and waits until the pending dialog opens. */
    async function closeUntilPending() {
      const write = await closeDuringWrite();
      await advance(LIMIT_MS);
      expect(pendingDialog()).toBeInTheDocument();
      return write;
    }

    it('says the save is still running once the wait reaches its limit', async () => {
      await closeDuringWrite();
      await advance(LIMIT_MS - 1);
      expect(pendingDialog()).toBeNull();
      await advance(1);
      expect(pendingDialog()).toHaveAccessibleDescription(
        'The save has not finished. You can close the drawer while it finishes, or wait here.'
      );
      expect(screen.getByRole('button', { name: 'Close anyway' })).not.toHaveClass('bg-red-600');
      expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull();
      expect(confirmDialog()).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('closes on "Close anyway" and keeps the change, which lands later', async () => {
      const { land } = await closeUntilPending();
      click('Close anyway');
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('spell-drawer')).toBeNull();
      expect(pendingDialog()).toBeNull();

      await land();
      await advance(50);
      expect(server.character.spells).toMatchObject([{ name: 'Bless', prepared: true }]);
      click('reopen');
      expect(toggle('Bless')).toHaveAttribute('aria-pressed', 'true');
      expect(saveState()).toHaveTextContent('Saved');

      // The queue is clean, so this close has nothing to wait for.
      fireEvent.click(closeButton());
      await advance(0);
      expect(onClose).toHaveBeenCalledTimes(2);
      expect(patches()).toHaveLength(1);
    });

    it('still shows the change, and waits again, when reopened during the write', async () => {
      await closeUntilPending();
      click('Close anyway');
      click('reopen');
      expect(toggle('Bless')).toHaveAttribute('aria-pressed', 'true');
      expect(saveState()).toHaveTextContent('Saving…');

      fireEvent.click(closeButton());
      await advance(LIMIT_MS - 1);
      expect(pendingDialog()).toBeNull();
      await advance(1);
      expect(pendingDialog()).toBeInTheDocument();
    });

    it('closes by itself when the save lands while the dialog is open', async () => {
      const { land } = await closeUntilPending();
      await land();
      expect(pendingDialog()).toBeNull();
      expect(confirmDialog()).toBeNull();
      expect(screen.queryByTestId('spell-drawer')).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('offers the discard when the save fails while the dialog is open', async () => {
      const { fail } = await closeUntilPending();
      await fail();
      expect(pendingDialog()).toBeNull();
      expect(confirmDialog()).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();

      click('Discard changes');
      expect(onClose).toHaveBeenCalledTimes(1);
      click('reopen');
      expect(toggle('Bless')).toHaveAttribute('aria-pressed', 'false');
    });

    it.each(['Keep waiting', 'Escape'])('waits again on a close after %s', async answer => {
      const { land } = await closeUntilPending();
      if (answer === 'Escape') pressEscape();
      else click(answer);
      expect(pendingDialog()).toBeNull();
      expect(toggle('Bless')).toHaveAttribute('aria-pressed', 'true');
      await advance(LIMIT_MS);
      expect(pendingDialog()).toBeNull();

      fireEvent.click(closeButton());
      await advance(LIMIT_MS - 1);
      expect(pendingDialog()).toBeNull();
      await advance(1);
      expect(pendingDialog()).toBeInTheDocument();
      await land();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(patches()).toHaveLength(1);
    });

    it.each(['land', 'fail'] as const)(
      'leaves the drawer open after "Keep waiting" when the write settles: %s',
      async result => {
        const write = await closeUntilPending();
        click('Keep waiting');
        await write[result]();
        expect(screen.getByTestId('spell-drawer')).toBeInTheDocument();
        expect(saveState()).toHaveTextContent(result === 'land' ? 'Saved' : 'Not saved');
        expect(pendingDialog()).toBeNull();
        expect(confirmDialog()).toBeNull();
        expect(onClose).not.toHaveBeenCalled();
      }
    );

    it.each(['land', 'fail'] as const)(
      'leaves a reopened drawer alone after "Close anyway" when the write settles: %s',
      async result => {
        const write = await closeUntilPending();
        click('Close anyway');
        click('reopen');
        await write[result]();
        expect(screen.getByTestId('spell-drawer')).toBeInTheDocument();
        expect(confirmDialog()).toBeNull();
        expect(onClose).toHaveBeenCalledTimes(1);
      }
    );

    it('closes with no dialog when the save lands before the limit', async () => {
      const { clear, land, timer } = await closeDuringWrite();
      await advance(LIMIT_MS - 1000);
      await land();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(timer).toBeDefined();
      expect(clear).toHaveBeenCalledWith(timer);
      await advance(LIMIT_MS);
      expect(pendingDialog()).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('clears the timer on unmount and ignores a write that settles after it', async () => {
      const { view, clear, land, timer } = await closeDuringWrite();
      expect(timer).toBeDefined();
      expect(clear).not.toHaveBeenCalledWith(timer);
      view.unmount();
      expect(clear).toHaveBeenCalledWith(timer);
      await land();
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  it('cancels only the confirm on one Escape', async () => {
    await closeWithFailedWrite();
    const sent = patches().length;
    pressEscape();
    await advance(5000);
    expect(confirmDialog()).toBeNull();
    expect(screen.getByTestId('spell-drawer')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    // The Escape did not start another close, which would have sent again.
    expect(patches()).toHaveLength(sent);
  });
});
