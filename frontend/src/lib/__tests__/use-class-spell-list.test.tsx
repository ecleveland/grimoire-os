import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { createTestQueryClient } from '@/test-utils/query';
import { useClassSpellList } from '../use-class-spell-list';

const mockApiFetch = vi.fn();

vi.mock('@/lib/api', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

function page<T>(data: T[], pageNum: number, lastPage: number) {
  return { data, total: data.length, page: pageNum, lastPage };
}

function renderList(...args: Parameters<typeof useClassSpellList>) {
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useClassSpellList(...args), { wrapper });
}

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue(page([], 1, 1));
});

describe('useClassSpellList (VEG-711)', () => {
  it('requests the class list up to the level ceiling', async () => {
    const { result } = renderList('Cleric', 3);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockApiFetch.mock.calls).toEqual([
      ['/srd/spells?class=Cleric&maxLevel=3&limit=100&page=1'],
    ]);
  });

  it('fetches every page and flattens the rows', async () => {
    mockApiFetch
      .mockResolvedValueOnce(page([{ id: 'a' }, { id: 'b' }], 1, 2))
      .mockResolvedValueOnce(page([{ id: 'c' }], 2, 2));
    const { result } = renderList('Wizard', 9);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    expect(mockApiFetch).toHaveBeenLastCalledWith(
      '/srd/spells?class=Wizard&maxLevel=9&limit=100&page=2'
    );
  });

  it('encodes a class name with a space and an ampersand', async () => {
    const { result } = renderList('Hex & Blade', 1);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockApiFetch).toHaveBeenCalledWith(
      '/srd/spells?class=Hex%20%26%20Blade&maxLevel=1&limit=100&page=1'
    );
  });

  it.each([
    [NaN, 0],
    [Infinity, 0],
    [-1, 0],
    [3.7, 3],
    [12, 9],
  ])('sends maxLevel %s as %i', async (maxLevel, sent) => {
    const { result } = renderList('Cleric', maxLevel);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockApiFetch).toHaveBeenCalledWith(
      `/srd/spells?class=Cleric&maxLevel=${sent}&limit=100&page=1`
    );
  });

  it.each([undefined, '', '   '])('makes no request for the class name %j', className => {
    const { result } = renderList(className, 3);
    expect(result.current.fetchStatus).toBe('idle');
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it('makes no request for a blank class name even when enabled is true', () => {
    const { result } = renderList(' ', 3, { enabled: true });
    expect(result.current.fetchStatus).toBe('idle');
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it('makes no request when enabled is false', () => {
    const { result } = renderList('Cleric', 3, { enabled: false });
    expect(result.current.fetchStatus).toBe('idle');
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it('exposes the error and refetches on demand', async () => {
    mockApiFetch.mockRejectedValueOnce(new Error('boom'));
    const { result } = renderList('Cleric', 3);
    await waitFor(() => expect(result.current.isError).toBe(true));
    await result.current.refetch();
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  });
});
