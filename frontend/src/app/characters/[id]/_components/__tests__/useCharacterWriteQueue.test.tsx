import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { ApiError } from '@/lib/api';
import { apiQueryKey } from '@/lib/query';
import { createTestQueryClient } from '@/test-utils/query';
import { makeCharacter } from '@/test-utils/character';
import type { Character } from '@/lib/types';
import { useCharacterWriteQueue } from '../useCharacterWriteQueue';
import { CHARACTER_CONFLICT_MESSAGE } from '../useCharacterMutation';

const KEY = apiQueryKey('/characters/char-1');

const mockApiFetch = vi.fn();
const mockToastError = vi.fn();

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    apiFetch: (...args: unknown[]) => mockApiFetch(...args),
  };
});
vi.mock('sonner', () => ({
  toast: { error: (...args: unknown[]) => mockToastError(...args) },
}));

function renderQueue(character: Character, client: QueryClient = createTestQueryClient()) {
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const view = renderHook(() => useCharacterWriteQueue(character, 'heroicInspiration'), {
    wrapper,
  });
  return { ...view, client, invalidate };
}

/** The request `apiFetch` received for call `index`, with the body parsed. */
function request(index = 0) {
  const [url, init] = mockApiFetch.mock.calls[index] as [string, RequestInit];
  return { url, init, body: JSON.parse(init.body as string) as Record<string, unknown> };
}

/**
 * Asserts call `index` was a PATCH of the character carrying `body`. Only a
 * write made while the page is hiding asks for keepalive.
 */
function expectPatch(index: number, body: Record<string, unknown>, keepalive = false) {
  const sent = request(index);
  expect(sent.url).toBe('/characters/char-1');
  expect(sent.init.method).toBe('PATCH');
  expect(sent.init.keepalive).toBe(keepalive);
  expect(sent.body).toEqual(body);
}

beforeEach(() => {
  mockApiFetch.mockReset();
  mockToastError.mockReset();
  // The hook logs failures through console.error; silence it so the error
  // cases don't spam the output.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('useCharacterWriteQueue', () => {
  it('PATCHes the field with the expected version and no keepalive', async () => {
    mockApiFetch.mockResolvedValue(makeCharacter({ version: 8, heroicInspiration: true }));
    const { result } = renderQueue(makeCharacter({ version: 7, heroicInspiration: false }));

    expect(result.current.value).toBe(false);
    act(() => result.current.change(true));
    await act(() => result.current.flush());

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expectPatch(0, { heroicInspiration: true, expectedVersion: 7 });
    expect(result.current.status).toBe('saved');
    expect(result.current.value).toBe(true);
  });

  it('asks for keepalive on a write flushed by pagehide', async () => {
    mockApiFetch.mockResolvedValue(makeCharacter({ version: 8 }));
    const { result } = renderQueue(makeCharacter({ version: 7, heroicInspiration: false }));

    act(() => result.current.change(true));
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });

    await waitFor(() => expect(result.current.status).toBe('saved'));
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expectPatch(0, { heroicInspiration: true, expectedVersion: 7 }, true);
  });

  it('sends no keepalive on a write flushed by unmount', async () => {
    mockApiFetch.mockResolvedValue(makeCharacter({ version: 8 }));
    const { result, unmount } = renderQueue(
      makeCharacter({ version: 7, heroicInspiration: false })
    );

    act(() => result.current.change(true));
    unmount();

    await waitFor(() => expect(mockApiFetch).toHaveBeenCalledTimes(1));
    expectPatch(0, { heroicInspiration: true, expectedVersion: 7 }, false);
  });

  it('sends the version from the last response with the next write', async () => {
    mockApiFetch.mockResolvedValue(makeCharacter({ version: 8 }));
    const { result } = renderQueue(makeCharacter({ version: 7, heroicInspiration: false }));

    act(() => result.current.change(true));
    await act(() => result.current.flush());
    act(() => result.current.change(false));
    await act(() => result.current.flush());

    expectPatch(0, { heroicInspiration: true, expectedVersion: 7 });
    expectPatch(1, { heroicInspiration: false, expectedVersion: 8 });
    expect(result.current.status).toBe('saved');
    expect(result.current.value).toBe(false);
  });

  it('refetches the character after a successful write', async () => {
    mockApiFetch.mockResolvedValue(makeCharacter({ version: 8 }));
    const { result, client } = renderQueue(makeCharacter());
    client.setQueryData(KEY, makeCharacter());

    act(() => result.current.change(true));
    await act(() => result.current.flush());

    expectPatch(0, { heroicInspiration: true, expectedVersion: 1 });

    await waitFor(() => expect(client.getQueryState(KEY)?.isInvalidated).toBe(true));
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it('merges the response into the cached character before the refetch lands (VEG-711)', async () => {
    mockApiFetch.mockResolvedValue(makeCharacter({ version: 8, heroicInspiration: true }));
    const { result, client } = renderQueue(makeCharacter({ version: 7 }));
    // GET returns a wider shape than PATCH, so a key only GET has must survive.
    client.setQueryData(KEY, { ...makeCharacter({ version: 7 }), detailOnly: 'kept' });

    act(() => result.current.change(true));
    await act(() => result.current.flush());

    expect(client.getQueryData(KEY)).toMatchObject({
      version: 8,
      heroicInspiration: true,
      detailOnly: 'kept',
    });
    // A cache write clears the invalidated mark, so the merge has to come first.
    expect(client.getQueryState(KEY)?.isInvalidated).toBe(true);
  });

  it('leaves an empty cache empty after a successful write (VEG-711)', async () => {
    mockApiFetch.mockResolvedValue(makeCharacter({ version: 8 }));
    const { result, client } = renderQueue(makeCharacter({ version: 7 }));

    act(() => result.current.change(true));
    await act(() => result.current.flush());

    expect(result.current.status).toBe('saved');
    expect(client.getQueryData(KEY)).toBeUndefined();
  });

  it('logs a failed refetch after a successful write and keeps the saved status', async () => {
    mockApiFetch.mockResolvedValue(makeCharacter({ version: 8 }));
    const { result, invalidate } = renderQueue(makeCharacter());
    const refetchErr = new Error('refetch failed');
    invalidate.mockRejectedValue(refetchErr);

    act(() => result.current.change(true));
    await act(() => result.current.flush());

    expectPatch(0, { heroicInspiration: true, expectedVersion: 1 });

    await waitFor(() =>
      expect(console.error).toHaveBeenCalledWith(
        'Failed to refetch character after write:',
        refetchErr
      )
    );
    expect(result.current.status).toBe('saved');
  });

  it('toasts the conflict message, refetches and resets the copy on a 409', async () => {
    mockApiFetch.mockRejectedValue(new ApiError(409, 'Version conflict'));
    const { result, client } = renderQueue(makeCharacter({ heroicInspiration: false }));
    client.setQueryData(KEY, makeCharacter());

    act(() => result.current.change(true));
    await act(() => result.current.flush());

    expectPatch(0, { heroicInspiration: true, expectedVersion: 1 });

    expect(mockToastError).toHaveBeenCalledTimes(1);
    expect(mockToastError).toHaveBeenCalledWith(CHARACTER_CONFLICT_MESSAGE);
    await waitFor(() => expect(client.getQueryState(KEY)?.isInvalidated).toBe(true));
    expect(result.current.value).toBe(false);
    expect(result.current.status).toBe('idle');
  });

  it('logs a failed refetch after a conflict', async () => {
    mockApiFetch.mockRejectedValue(new ApiError(409, 'Version conflict'));
    const { result, invalidate } = renderQueue(makeCharacter());
    const refetchErr = new Error('refetch failed');
    invalidate.mockRejectedValue(refetchErr);

    act(() => result.current.change(true));
    await act(() => result.current.flush());

    expectPatch(0, { heroicInspiration: true, expectedVersion: 1 });

    await waitFor(() =>
      expect(console.error).toHaveBeenCalledWith(
        'Failed to refetch character after conflict:',
        refetchErr
      )
    );
    expect(mockToastError).toHaveBeenCalledWith(CHARACTER_CONFLICT_MESSAGE);
  });

  it('logs a 500 without a toast and keeps the working copy for a retry', async () => {
    const serverErr = new ApiError(500, 'Internal server error');
    mockApiFetch.mockRejectedValue(serverErr);
    const { result, invalidate } = renderQueue(makeCharacter({ heroicInspiration: false }));

    act(() => result.current.change(true));
    await act(() => result.current.flush());

    expectPatch(0, { heroicInspiration: true, expectedVersion: 1 });

    expect(mockToastError).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith('Failed to write character:', serverErr);
    expect(result.current.status).toBe('error');
    expect(result.current.error).toBe(serverErr);
    expect(result.current.value).toBe(true);
  });

  it('treats a rejection that is not an ApiError as a plain failure', async () => {
    const networkErr = new TypeError('Failed to fetch');
    mockApiFetch.mockRejectedValue(networkErr);
    const { result } = renderQueue(makeCharacter({ heroicInspiration: false }));

    act(() => result.current.change(true));
    await act(() => result.current.flush());

    expectPatch(0, { heroicInspiration: true, expectedVersion: 1 });

    expect(mockToastError).not.toHaveBeenCalled();
    expect(result.current.status).toBe('error');
    expect(result.current.error).toBe(networkErr);
    expect(result.current.value).toBe(true);
  });
});
