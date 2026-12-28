import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useWriteQueue } from '../use-write-queue';
import type { WriteContext, WriteQueueOptions } from '../use-write-queue';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {};
  let reject: (err: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const CONFLICT = new Error('conflict');
const ORDINARY: WriteContext = { unloading: false };
const UNLOADING: WriteContext = { unloading: true };

type Props = WriteQueueOptions<string[]>;

function makeProps(over: Partial<Props> = {}): Props {
  return {
    value: ['a'],
    version: 1,
    send: vi.fn(() => Promise.resolve({ version: 2 })),
    isConflict: err => err === CONFLICT,
    onConflict: vi.fn(),
    onError: vi.fn(),
    ...over,
  };
}

function renderQueue(over: Partial<Props> = {}) {
  const props = makeProps(over);
  const view = renderHook((p: Props) => useWriteQueue(p), { initialProps: props });
  return { ...view, props };
}

/** A send mock that hands back a fresh deferred per call, so each write settles by hand. */
function controlledSend() {
  const writes: Deferred<{ version: number }>[] = [];
  const send = vi.fn((_value: string[], _version: number, _context: WriteContext) => {
    const d = deferred<{ version: number }>();
    writes.push(d);
    return d.promise;
  });
  return { send, writes };
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useWriteQueue', () => {
  it('starts idle with the saved value as the working copy', () => {
    const { result } = renderQueue();

    expect(result.current.value).toEqual(['a']);
    expect(result.current.status).toBe('idle');
    expect(result.current.error).toBeUndefined();
  });

  it('updates the working copy at once and sends nothing before the delay', async () => {
    const { send } = controlledSend();
    const { result } = renderQueue({ send });

    act(() => result.current.change(['b']));

    expect(result.current.value).toEqual(['b']);
    await advance(399);
    expect(send).not.toHaveBeenCalled();
  });

  it('sends the working copy with the saved version when the timer fires', async () => {
    const { send } = controlledSend();
    const { result } = renderQueue({ send, version: 4 });

    act(() => result.current.change(['b']));
    await advance(400);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(['b'], 4, ORDINARY);
  });

  it('makes one write carrying the last value after ten changes', async () => {
    const { send } = controlledSend();
    const { result } = renderQueue({ send });

    for (let i = 1; i <= 10; i++) {
      act(() => result.current.change([`v${i}`]));
      await advance(399);
      expect(send).not.toHaveBeenCalled();
    }
    await advance(1);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(['v10'], 1, ORDINARY);
  });

  it('honours a custom delay', async () => {
    const { send } = controlledSend();
    const { result } = renderQueue({ send, delayMs: 50 });

    act(() => result.current.change(['b']));
    await advance(50);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('applies two updater changes made in one tick', async () => {
    const { send } = controlledSend();
    const { result } = renderQueue({ send });

    act(() => {
      result.current.change(prev => [...prev, 'b']);
      result.current.change(prev => [...prev, 'c']);
    });

    expect(result.current.value).toEqual(['a', 'b', 'c']);
    await advance(400);
    expect(send).toHaveBeenCalledWith(['a', 'b', 'c'], 1, ORDINARY);
  });

  it('walks the status from idle to saving to saved', async () => {
    const { send, writes } = controlledSend();
    const { result } = renderQueue({ send });

    expect(result.current.status).toBe('idle');
    act(() => result.current.change(['b']));
    expect(result.current.status).toBe('idle');
    await advance(400);
    expect(result.current.status).toBe('saving');

    await act(async () => writes[0].resolve({ version: 2 }));

    expect(result.current.status).toBe('saved');
    expect(result.current.value).toEqual(['b']);
  });

  it('makes exactly one more write for changes made during a write, with the new version', async () => {
    const { send, writes } = controlledSend();
    const { result } = renderQueue({ send });

    act(() => result.current.change(['b']));
    await advance(400);
    act(() => result.current.change(['c']));
    act(() => result.current.change(['d']));
    // The timer fires while the first write is still out, so nothing more is sent yet.
    await advance(400);
    expect(send).toHaveBeenCalledTimes(1);

    await act(async () => writes[0].resolve({ version: 2 }));

    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(['d'], 2, ORDINARY);
    expect(result.current.status).toBe('saving');

    await act(async () => writes[1].resolve({ version: 3 }));
    await advance(1000);

    expect(send).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('saved');
  });

  it('uses the version from the last response for the next write', async () => {
    const { send, writes } = controlledSend();
    const { result } = renderQueue({ send });

    act(() => result.current.change(['b']));
    await advance(400);
    await act(async () => writes[0].resolve({ version: 9 }));
    act(() => result.current.change(['c']));
    await advance(400);

    expect(send).toHaveBeenLastCalledWith(['c'], 9, ORDINARY);
  });

  describe('flush', () => {
    it('sends at once and resolves when the queue drains', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });
      const settled = vi.fn();

      act(() => result.current.change(['b']));
      let flushed: Promise<void> = Promise.resolve();
      act(() => {
        flushed = result.current.flush().then(settled);
      });

      expect(send).toHaveBeenCalledWith(['b'], 1, ORDINARY);
      await act(async () => {});
      expect(settled).not.toHaveBeenCalled();

      await act(async () => writes[0].resolve({ version: 2 }));
      await act(async () => {
        await flushed;
      });

      expect(settled).toHaveBeenCalledTimes(1);
      expect(result.current.status).toBe('saved');
      // The cancelled timer never sends a second copy.
      await advance(1000);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('covers a change made during a write with the follow-up write', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });
      const settled = vi.fn();

      act(() => result.current.change(['b']));
      await advance(400);
      act(() => result.current.change(['c']));
      let flushed: Promise<void> = Promise.resolve();
      act(() => {
        flushed = result.current.flush().then(settled);
      });

      expect(send).toHaveBeenCalledTimes(1);

      await act(async () => writes[0].resolve({ version: 2 }));
      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith(['c'], 2, ORDINARY);
      expect(settled).not.toHaveBeenCalled();

      await act(async () => writes[1].resolve({ version: 3 }));
      await act(async () => {
        await flushed;
      });
      expect(settled).toHaveBeenCalledTimes(1);
    });

    it('resolves after the write in flight when nothing new is dirty', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });
      const settled = vi.fn();

      act(() => result.current.change(['b']));
      await advance(400);
      act(() => {
        void result.current.flush().then(settled);
      });

      await act(async () => {});
      expect(settled).not.toHaveBeenCalled();

      await act(async () => writes[0].resolve({ version: 2 }));

      expect(settled).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('sends nothing and resolves when nothing is pending', async () => {
      const { send } = controlledSend();
      const { result } = renderQueue({ send });

      await act(async () => {
        await result.current.flush();
      });

      expect(send).not.toHaveBeenCalled();
      expect(result.current.status).toBe('idle');
    });
  });

  describe('failure', () => {
    it('keeps the working copy, reports the error and sends nothing more', async () => {
      const { send, writes } = controlledSend();
      const onError = vi.fn();
      const boom = new Error('boom');
      const { result } = renderQueue({ send, onError });

      act(() => result.current.change(['b']));
      await advance(400);
      await act(async () => writes[0].reject(boom));

      expect(result.current.value).toEqual(['b']);
      expect(result.current.status).toBe('error');
      expect(result.current.error).toBe(boom);
      expect(onError).toHaveBeenCalledWith(boom);

      await advance(5000);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('resends the working copy on retry and clears the error once saved', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });

      act(() => result.current.change(['b']));
      await advance(400);
      await act(async () => writes[0].reject(new Error('boom')));

      act(() => result.current.retry());

      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith(['b'], 1, ORDINARY);
      expect(result.current.status).toBe('saving');
      expect(result.current.error).toBeUndefined();

      await act(async () => writes[1].resolve({ version: 2 }));
      expect(result.current.status).toBe('saved');
    });

    it('sends again after the delay when the next change follows a failure', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });

      act(() => result.current.change(['b']));
      await advance(400);
      await act(async () => writes[0].reject(new Error('boom')));

      act(() => result.current.change(['c']));
      expect(result.current.status).toBe('error');
      await advance(400);

      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith(['c'], 1, ORDINARY);
      expect(result.current.status).toBe('saving');
    });

    it('resolves a pending flush when the write fails', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });
      const settled = vi.fn();

      act(() => result.current.change(['b']));
      act(() => {
        void result.current.flush().then(settled);
      });
      await act(async () => writes[0].reject(new Error('boom')));

      expect(settled).toHaveBeenCalledTimes(1);
    });

    it('reports an error when send throws before returning a promise', async () => {
      const boom = new Error('sync boom');
      const send = vi.fn(() => {
        throw boom;
      });
      const { result } = renderQueue({ send });

      act(() => result.current.change(['b']));
      await advance(400);

      expect(result.current.status).toBe('error');
      expect(result.current.error).toBe(boom);
      expect(result.current.value).toEqual(['b']);
    });

    it('treats every rejection as a plain failure when no callbacks are given', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderHook(() =>
        useWriteQueue<string[]>({ value: ['a'], version: 1, send })
      );

      act(() => result.current.change(['b']));
      await advance(400);
      await act(async () => writes[0].reject(CONFLICT));

      expect(result.current.status).toBe('error');
      expect(result.current.value).toEqual(['b']);
    });

    it('sends nothing on retry when nothing is pending', () => {
      const { send } = controlledSend();
      const { result } = renderQueue({ send });

      act(() => result.current.retry());

      expect(send).not.toHaveBeenCalled();
      expect(result.current.status).toBe('idle');
    });
  });

  describe('conflict', () => {
    it('drops the unsent change, resets the copy to the saved value and calls onConflict', async () => {
      const { send, writes } = controlledSend();
      const onConflict = vi.fn();
      const onError = vi.fn();
      const { result } = renderQueue({ send, onConflict, onError });

      act(() => result.current.change(['b']));
      await advance(400);
      act(() => result.current.change(['c']));
      await act(async () => writes[0].reject(CONFLICT));

      expect(result.current.value).toEqual(['a']);
      expect(result.current.status).toBe('idle');
      expect(result.current.error).toBeUndefined();
      expect(onConflict).toHaveBeenCalledWith(CONFLICT);
      expect(onError).not.toHaveBeenCalled();

      // The change made during the write never goes out.
      await advance(5000);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('resolves a pending flush', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });
      const settled = vi.fn();

      act(() => result.current.change(['b']));
      act(() => {
        void result.current.flush().then(settled);
      });
      await act(async () => writes[0].reject(CONFLICT));

      expect(settled).toHaveBeenCalledTimes(1);
    });

    it('adopts the reloaded value and version that arrive after the conflict', async () => {
      const { send, writes } = controlledSend();
      const { result, rerender, props } = renderQueue({ send });

      act(() => result.current.change(['b']));
      await advance(400);
      await act(async () => writes[0].reject(CONFLICT));
      rerender({ ...props, value: ['z'], version: 5 });

      expect(result.current.value).toEqual(['z']);
      act(() => result.current.change(['y']));
      await advance(400);
      expect(send).toHaveBeenLastCalledWith(['y'], 5, ORDINARY);
    });

    it('takes the saved version that arrived while dirty, so the next write does not conflict', async () => {
      const { send, writes } = controlledSend();
      const { result, rerender, props } = renderQueue({ send, version: 7 });

      act(() => result.current.change(['b']));
      rerender({ ...props, value: ['x'], version: 8 });
      await advance(400);
      expect(send).toHaveBeenCalledWith(['b'], 7, ORDINARY);
      await act(async () => writes[0].reject(CONFLICT));

      expect(result.current.value).toEqual(['x']);

      // The reload returns the same v8 data, so the props never change again.
      act(() => result.current.change(['y']));
      await advance(400);
      expect(send).toHaveBeenLastCalledWith(['y'], 8, ORDINARY);
    });

    it('keeps its own version on conflict when the saved version is older', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send, version: 1 });

      act(() => result.current.change(['b']));
      await advance(400);
      await act(async () => writes[0].resolve({ version: 3 }));
      act(() => result.current.change(['c']));
      await advance(400);
      await act(async () => writes[1].reject(CONFLICT));
      act(() => result.current.change(['d']));
      await advance(400);

      expect(send).toHaveBeenLastCalledWith(['d'], 3, ORDINARY);
    });

    it('works without an onConflict callback', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send, onConflict: undefined });

      act(() => result.current.change(['b']));
      await advance(400);
      await act(async () => writes[0].reject(CONFLICT));

      expect(result.current.value).toEqual(['a']);
      expect(result.current.status).toBe('idle');
    });
  });

  describe('resync from props', () => {
    it('follows a newer saved value when the queue is clean', () => {
      const { result, rerender, props } = renderQueue();

      rerender({ ...props, value: ['x'], version: 2 });

      expect(result.current.value).toEqual(['x']);
    });

    it('follows a new value at the same version', () => {
      const { result, rerender, props } = renderQueue();

      rerender({ ...props, value: ['x'] });

      expect(result.current.value).toEqual(['x']);
    });

    it('ignores a saved value older than the version the queue holds', async () => {
      const { send, writes } = controlledSend();
      const { result, rerender, props } = renderQueue({ send });

      act(() => result.current.change(['b']));
      await advance(400);
      await act(async () => writes[0].resolve({ version: 2 }));
      // A refetch that started before the write lands with the old value.
      rerender({ ...props, value: ['stale'], version: 1 });

      expect(result.current.value).toEqual(['b']);

      rerender({ ...props, value: ['b'], version: 2 });
      expect(result.current.value).toEqual(['b']);
    });

    it('ignores a newer saved value while a change is unsent', async () => {
      const { result, rerender, props } = renderQueue();

      act(() => result.current.change(['b']));
      rerender({ ...props, value: ['x'], version: 2 });

      expect(result.current.value).toEqual(['b']);
    });

    it('ignores a newer saved value while a write is in flight', async () => {
      const { send } = controlledSend();
      const { result, rerender, props } = renderQueue({ send });

      act(() => result.current.change(['b']));
      await advance(400);
      rerender({ ...props, send, value: ['x'], version: 2 });

      expect(result.current.value).toEqual(['b']);
    });
  });

  describe('page hide and unmount', () => {
    it('flushes a pending change on pagehide', async () => {
      const { send } = controlledSend();
      const { result } = renderQueue({ send });

      act(() => result.current.change(['b']));
      act(() => {
        window.dispatchEvent(new Event('pagehide'));
      });

      expect(send).toHaveBeenCalledWith(['b'], 1, UNLOADING);
    });

    it('marks a follow-up write that starts after pagehide as unloading', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });

      act(() => result.current.change(['b']));
      await advance(400);
      act(() => result.current.change(['c']));
      act(() => {
        window.dispatchEvent(new Event('pagehide'));
      });
      await act(async () => writes[0].resolve({ version: 2 }));

      expect(send).toHaveBeenNthCalledWith(1, ['b'], 1, ORDINARY);
      expect(send).toHaveBeenNthCalledWith(2, ['c'], 2, UNLOADING);
    });

    it('treats a write after pageshow as ordinary again', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });

      act(() => result.current.change(['b']));
      act(() => {
        window.dispatchEvent(new Event('pagehide'));
      });
      await act(async () => writes[0].resolve({ version: 2 }));
      act(() => {
        window.dispatchEvent(new Event('pageshow'));
      });
      act(() => result.current.change(['c']));
      await advance(400);

      expect(send).toHaveBeenNthCalledWith(1, ['b'], 1, UNLOADING);
      expect(send).toHaveBeenNthCalledWith(2, ['c'], 2, ORDINARY);
    });

    it('flushes a pending change on unmount', () => {
      const { send } = controlledSend();
      const { result, unmount } = renderQueue({ send });

      act(() => result.current.change(['b']));
      unmount();

      expect(send).toHaveBeenCalledWith(['b'], 1, ORDINARY);
    });

    it('marks an unmount flush after pagehide as unloading', () => {
      const { send } = controlledSend();
      const { result, unmount } = renderQueue({ send });

      act(() => {
        window.dispatchEvent(new Event('pagehide'));
      });
      act(() => result.current.change(['b']));
      unmount();

      expect(send).toHaveBeenCalledWith(['b'], 1, UNLOADING);
    });

    it('sends nothing on unmount when nothing is pending', () => {
      const { send } = controlledSend();
      const { unmount } = renderQueue({ send });

      unmount();

      expect(send).not.toHaveBeenCalled();
    });

    it('stops listening for pagehide after unmount', () => {
      const { send } = controlledSend();
      const { unmount } = renderQueue({ send });

      unmount();
      window.dispatchEvent(new Event('pagehide'));

      expect(send).not.toHaveBeenCalled();
    });

    it('finishes a write that settles after unmount and sends the follow-up', async () => {
      const { send, writes } = controlledSend();
      const { result, unmount } = renderQueue({ send });

      act(() => result.current.change(['b']));
      await advance(400);
      act(() => result.current.change(['c']));
      unmount();

      await act(async () => writes[0].resolve({ version: 2 }));

      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenNthCalledWith(1, ['b'], 1, ORDINARY);
      expect(send).toHaveBeenLastCalledWith(['c'], 2, ORDINARY);
    });

    it('still calls onConflict for a conflict that lands after unmount', async () => {
      const { send, writes } = controlledSend();
      const onConflict = vi.fn();
      const { result, unmount } = renderQueue({ send, onConflict });

      act(() => result.current.change(['b']));
      await advance(400);
      unmount();

      await act(async () => writes[0].reject(CONFLICT));

      expect(onConflict).toHaveBeenCalledWith(CONFLICT);
    });
  });

  describe('flush result (VEG-711)', () => {
    /** Flushes and collects the result once the promise settles. */
    function flushInto(result: { current: { flush: () => Promise<boolean> } }) {
      const settled = vi.fn();
      act(() => {
        void result.current.flush().then(settled);
      });
      return settled;
    }

    it('resolves true when nothing was pending', async () => {
      const { result } = renderQueue();

      const settled = flushInto(result);
      await act(async () => {});

      expect(settled).toHaveBeenCalledWith(true);
    });

    it('resolves true once the write lands', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });

      act(() => result.current.change(['b']));
      const settled = flushInto(result);
      await act(async () => writes[0].resolve({ version: 2 }));

      expect(settled).toHaveBeenCalledWith(true);
    });

    it('resolves false when the write fails', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });

      act(() => result.current.change(['b']));
      const settled = flushInto(result);
      await act(async () => writes[0].reject(new Error('boom')));

      expect(settled).toHaveBeenCalledWith(false);
    });

    it('resolves true after a conflict, which leaves nothing unsent', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });

      act(() => result.current.change(['b']));
      const settled = flushInto(result);
      await act(async () => writes[0].reject(CONFLICT));

      expect(settled).toHaveBeenCalledWith(true);
    });
  });

  describe('discard (VEG-711)', () => {
    it('restores the saved value and never sends the change', async () => {
      const { send } = controlledSend();
      const { result } = renderQueue({ send });

      act(() => result.current.change(['b']));
      act(() => result.current.discard());

      expect(result.current.value).toEqual(['a']);
      expect(result.current.status).toBe('idle');
      await advance(5000);
      expect(send).not.toHaveBeenCalled();
    });

    it('clears a failed write, so retry and unmount send nothing', async () => {
      const { send, writes } = controlledSend();
      const { result, unmount } = renderQueue({ send });

      act(() => result.current.change(['b']));
      await advance(400);
      await act(async () => writes[0].reject(new Error('boom')));
      act(() => result.current.discard());

      expect(result.current.value).toEqual(['a']);
      expect(result.current.status).toBe('idle');
      expect(result.current.error).toBeUndefined();
      act(() => result.current.retry());
      unmount();
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('restores the last value the server accepted when the props lag behind', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });

      act(() => result.current.change(['b']));
      await advance(400);
      await act(async () => writes[0].resolve({ version: 2 }));
      act(() => result.current.change(['c']));
      act(() => result.current.discard());

      expect(result.current.value).toEqual(['b']);
    });

    it('takes a saved value and version that arrived while dirty', async () => {
      const { send } = controlledSend();
      const { result, rerender, props } = renderQueue({ send });

      act(() => result.current.change(['b']));
      rerender({ ...props, value: ['x'], version: 6 });
      act(() => result.current.discard());
      expect(result.current.value).toEqual(['x']);

      act(() => result.current.change(['y']));
      await advance(400);
      expect(send).toHaveBeenCalledWith(['y'], 6, ORDINARY);
    });

    it('follows a write in flight that lands, because the server now holds its value', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });

      act(() => result.current.change(['b']));
      await advance(400);
      act(() => result.current.change(['c']));
      act(() => result.current.discard());
      expect(result.current.value).toEqual(['a']);
      expect(result.current.status).toBe('idle');

      await act(async () => writes[0].resolve({ version: 2 }));
      expect(result.current.value).toEqual(['b']);
      expect(result.current.status).toBe('idle');
      await advance(5000);
      expect(send).toHaveBeenCalledTimes(1);

      // The queue is not stuck, and the next write carries the new version.
      act(() => result.current.change(['d']));
      await advance(400);
      expect(send).toHaveBeenLastCalledWith(['d'], 2, ORDINARY);
    });

    it('stays clean when a write in flight fails after the discard', async () => {
      const { send, writes } = controlledSend();
      const onError = vi.fn();
      const { result } = renderQueue({ send, onError });

      act(() => result.current.change(['b']));
      await advance(400);
      act(() => result.current.discard());
      const settled = vi.fn();
      act(() => {
        void result.current.flush().then(settled);
      });
      await act(async () => writes[0].reject(new Error('boom')));

      expect(settled).toHaveBeenCalledWith(true);
      expect(result.current.value).toEqual(['a']);
      expect(result.current.status).toBe('idle');
      expect(onError).not.toHaveBeenCalled();
      act(() => result.current.retry());
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('sends a change made after the discard once the write in flight returns', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });

      act(() => result.current.change(['b']));
      await advance(400);
      act(() => result.current.discard());
      act(() => result.current.change(prev => [...prev, 'z']));
      await act(async () => writes[0].resolve({ version: 2 }));

      expect(send).toHaveBeenLastCalledWith(['a', 'z'], 2, ORDINARY);
      await act(async () => writes[1].resolve({ version: 3 }));
      expect(result.current.value).toEqual(['a', 'z']);
      expect(result.current.status).toBe('saved');
    });

    it('keeps a change made after the discard when the write in flight fails', async () => {
      const { send, writes } = controlledSend();
      const { result } = renderQueue({ send });

      act(() => result.current.change(['b']));
      await advance(400);
      act(() => result.current.discard());
      act(() => result.current.change(['z']));
      await act(async () => writes[0].reject(new Error('boom')));

      expect(result.current.value).toEqual(['z']);
      expect(result.current.status).toBe('error');
      await advance(400);
      expect(send).toHaveBeenLastCalledWith(['z'], 1, ORDINARY);
    });

    it('does nothing to a clean queue', () => {
      const { send } = controlledSend();
      const { result } = renderQueue({ send });

      act(() => result.current.discard());

      expect(result.current.value).toEqual(['a']);
      expect(result.current.status).toBe('idle');
      expect(send).not.toHaveBeenCalled();
    });
  });

  it('keeps change, flush, retry and discard stable across renders', async () => {
    const { send, writes } = controlledSend();
    const { result } = renderQueue({ send });
    const first = result.current;

    act(() => result.current.change(['b']));
    await advance(400);
    await act(async () => writes[0].resolve({ version: 2 }));

    expect(result.current.change).toBe(first.change);
    expect(result.current.flush).toBe(first.flush);
    expect(result.current.retry).toBe(first.retry);
    expect(result.current.discard).toBe(first.discard);
  });
});
