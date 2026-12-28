import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import SpellAddForm from '../SpellAddForm';
import type { SrdSpell } from '@/lib/types';

// Stub the catalog picker, whose debounced search has its own spec. The stub
// fires onSelect with a fixed spell and exposes the props the form passes down.
const catalogSpell: SrdSpell = {
  id: 'spell-x',
  name: 'Counterspell',
  level: 3,
  school: 'Abjuration',
  castingTime: '1 reaction',
  range: '60 feet',
  components: 'S',
  duration: 'Instantaneous',
  description: '',
  classes: [],
  ritual: false,
  concentration: false,
  source: 'SRD',
  contentSource: 'srd',
};
vi.mock('@/components/SrdSpellSearch', () => ({
  default: ({
    onSelect,
    placeholder,
    disabled,
  }: {
    onSelect: (spell: SrdSpell) => void;
    placeholder?: string;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={() => onSelect(catalogSpell)}>
      {placeholder}
    </button>
  ),
}));

function renderForm(disabled?: boolean) {
  const onAddCatalog = vi.fn();
  const onAddFree = vi.fn();
  render(<SpellAddForm onAddCatalog={onAddCatalog} onAddFree={onAddFree} disabled={disabled} />);
  return { onAddCatalog, onAddFree };
}

const nameInput = () => screen.getByLabelText('New spell name');
const levelInput = () => screen.getByLabelText('New spell level');
const addButton = () => screen.getByRole('button', { name: 'Add spell' });

function fill(name: string, level: string) {
  fireEvent.change(nameInput(), { target: { value: name } });
  fireEvent.change(levelInput(), { target: { value: level } });
}

describe('SpellAddForm (VEG-711)', () => {
  it('adds a trimmed leveled entry as prepared and clears both fields', () => {
    const { onAddFree } = renderForm();
    fill('  Moonlit Ward ', '2');
    fireEvent.click(addButton());

    expect(onAddFree).toHaveBeenCalledTimes(1);
    expect(onAddFree).toHaveBeenCalledWith({ level: 2, name: 'Moonlit Ward', prepared: true });
    expect(nameInput()).toHaveValue('');
    expect(levelInput()).toHaveValue(1);
  });

  it('adds a cantrip as not prepared', () => {
    const { onAddFree } = renderForm();
    fill('Spark', '0');
    fireEvent.click(addButton());
    expect(onAddFree).toHaveBeenCalledWith({ level: 0, name: 'Spark', prepared: false });
  });

  it.each([
    ['12', 9],
    ['-3', 0],
  ])('clamps a typed level of %s to %i', (typed, level) => {
    const { onAddFree } = renderForm();
    fill('Wish', typed);
    fireEvent.click(addButton());
    expect(onAddFree.mock.calls[0][0].level).toBe(level);
  });

  it('disables the button while the name is blank', () => {
    renderForm();
    expect(addButton()).toBeDisabled();
    fill('   ', '1');
    expect(addButton()).toBeDisabled();
    fill('Bless', '1');
    expect(addButton()).toBeEnabled();
  });

  it('hands a catalog pick to onAddCatalog', () => {
    const { onAddCatalog, onAddFree } = renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Search the catalog to add a spell…' }));
    expect(onAddCatalog).toHaveBeenCalledWith(catalogSpell);
    expect(onAddFree).not.toHaveBeenCalled();
  });

  it('disables every control when disabled', () => {
    renderForm(true);
    expect(nameInput()).toBeDisabled();
    expect(levelInput()).toBeDisabled();
    expect(addButton()).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Search the catalog to add a spell…' })
    ).toBeDisabled();
  });
});
