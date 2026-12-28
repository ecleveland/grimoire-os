'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export type WriteQueueStatus = 'idle' | 'saving' | 'saved' | 'error';

export interface WriteContext {
  /** True when the write starts while the page is hiding. */
  unloading: boolean;
}

export interface WriteQueueOptions<T> {
  /** The saved value, from the server. */
  value: T;
  /** The saved version, sent as the optimistic-lock version. */
  version: number;
  /** Writes the whole value and resolves with the version the server assigned. */
  send: (value: T, version: number, context: WriteContext) => Promise<{ version: number }>;
  /** True for a rejection that means the saved version moved on elsewhere. */
  isConflict?: (err: unknown) => boolean;
  onConflict?: (err: unknown) => void;
  onError?: (err: unknown) => void;
  /** Quiet period after the last change before a write goes out. */
  delayMs?: number;
}

export interface WriteQueue<T> {
  /** The working copy, which leads the saved value while changes are unsent. */
  value: T;
  change: (next: T | ((prev: T) => T)) => void;
  /**
   * Sends now. Resolves true once nothing is unsent or in flight, or false when
   * a write failed and the copy still leads the saved value. Never rejects.
   */
  flush: () => Promise<boolean>;
  /** Sends the working copy again after a failed write. */
  retry: () => void;
  /** Drops the unsent change and goes back to the saved value. */
  discard: () => void;
  status: WriteQueueStatus;
  error: unknown;
}

const DEFAULT_DELAY_MS = 400;

/**
 * Holds a working copy of one saved field and writes it back in the
 * background, so a control never waits on the server between changes.
 *
 * Each change restarts a quiet-period timer. When it fires the queue sends the
 * whole copy with its version. Exactly one write is in flight at a time: a
 * change made during a write marks the copy dirty, and the returning write
 * sends again at once with the version from its response.
 *
 * A failed write keeps the copy and waits for `retry` or the next change. A
 * conflict drops the unsent change and falls back to the saved value, which
 * the caller is expected to reload.
 *
 * `discard` cannot recall a write in flight. That write finishes on its own: if
 * it lands, the copy takes the value it carried, because the server now holds
 * it. If it fails, the queue stays clean and reports nothing.
 */
export function useWriteQueue<T>(options: WriteQueueOptions<T>): WriteQueue<T> {
  const { value, version } = options;

  const [copy, setCopy] = useState<T>(value);
  const [status, setStatus] = useState<WriteQueueStatus>('idle');
  const [error, setError] = useState<unknown>(undefined);

  const optionsRef = useRef(options);
  const copyRef = useRef(value);
  const savedValueRef = useRef(value);
  const savedVersionRef = useRef(version);
  const versionRef = useRef(version);
  const dirtyRef = useRef(false);
  const inFlightRef = useRef(false);
  // True when `discard` ran during the write in flight.
  const discardedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waitersRef = useRef<((clean: boolean) => void)[]>([]);
  const mountedRef = useRef(true);
  const pageHiddenRef = useRef(false);

  useEffect(() => {
    optionsRef.current = options;
  });

  const applyCopy = useCallback((next: T) => {
    copyRef.current = next;
    if (mountedRef.current) setCopy(next);
  }, []);

  const applyStatus = useCallback((next: WriteQueueStatus, err?: unknown) => {
    if (!mountedRef.current) return;
    setStatus(next);
    setError(err);
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const settleWaiters = useCallback(() => {
    const waiters = waitersRef.current;
    waitersRef.current = [];
    waiters.forEach(resolve => resolve(!dirtyRef.current));
  }, []);

  // A saved version that arrived while the queue was dirty was skipped by the
  // resync, and a reload may bring the same props back, so the queue takes it here.
  const resetToSaved = useCallback(() => {
    dirtyRef.current = false;
    clearTimer();
    applyCopy(savedValueRef.current);
    versionRef.current = Math.max(versionRef.current, savedVersionRef.current);
    applyStatus('idle');
  }, [applyCopy, applyStatus, clearTimer]);

  const sendNow = useCallback(() => {
    if (inFlightRef.current) return;
    if (!dirtyRef.current) {
      settleWaiters();
      return;
    }
    inFlightRef.current = true;
    applyStatus('saving');

    // Each returning write sends again at once while the copy is dirty, so the
    // in-flight flag stays set across the whole chain.
    const writeLoop = () => {
      dirtyRef.current = false;
      discardedRef.current = false;
      const { send } = optionsRef.current;
      const sentValue = copyRef.current;
      const sentVersion = versionRef.current;
      // A fetch started after unmount still completes, so only a hiding page asks
      // for an unload-safe write.
      const context: WriteContext = { unloading: pageHiddenRef.current };
      // The executor runs `send` synchronously, so a throw becomes a rejection.
      new Promise<{ version: number }>(resolve =>
        resolve(send(sentValue, sentVersion, context))
      ).then(
        response => {
          versionRef.current = response.version;
          // The props can lag behind the response, so a later reset uses this.
          if (response.version > savedVersionRef.current) {
            savedValueRef.current = sentValue;
            savedVersionRef.current = response.version;
          }
          if (dirtyRef.current) {
            writeLoop();
            return;
          }
          inFlightRef.current = false;
          if (discardedRef.current) resetToSaved();
          else applyStatus('saved');
          settleWaiters();
        },
        (err: unknown) => {
          inFlightRef.current = false;
          const { isConflict, onConflict, onError } = optionsRef.current;
          if (isConflict?.(err)) {
            resetToSaved();
            onConflict?.(err);
          } else if (discardedRef.current && !dirtyRef.current) {
            resetToSaved();
          } else {
            dirtyRef.current = true;
            applyStatus('error', err);
            onError?.(err);
          }
          settleWaiters();
        }
      );
    };
    writeLoop();
  }, [applyStatus, resetToSaved, settleWaiters]);

  const change = useCallback(
    (next: T | ((prev: T) => T)) => {
      const resolved =
        typeof next === 'function' ? (next as (prev: T) => T)(copyRef.current) : next;
      applyCopy(resolved);
      dirtyRef.current = true;
      clearTimer();
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        sendNow();
      }, optionsRef.current.delayMs ?? DEFAULT_DELAY_MS);
    },
    [applyCopy, clearTimer, sendNow]
  );

  const flush = useCallback((): Promise<boolean> => {
    clearTimer();
    if (!dirtyRef.current && !inFlightRef.current) return Promise.resolve(true);
    const drained = new Promise<boolean>(resolve => {
      waitersRef.current.push(resolve);
    });
    sendNow();
    return drained;
  }, [clearTimer, sendNow]);

  const retry = useCallback(() => {
    clearTimer();
    sendNow();
  }, [clearTimer, sendNow]);

  const discard = useCallback(() => {
    discardedRef.current = inFlightRef.current;
    resetToSaved();
  }, [resetToSaved]);

  const flushIfDirty = useCallback(() => {
    if (dirtyRef.current) void flush();
  }, [flush]);

  // Adopt the saved value only when nothing local leads it and the server
  // version has not fallen behind the queue's. A refetch that started before
  // the last write would otherwise snap the copy back to an older value.
  useEffect(() => {
    if (version >= savedVersionRef.current) {
      savedValueRef.current = value;
      savedVersionRef.current = version;
    }
    if (dirtyRef.current || inFlightRef.current || version < versionRef.current) return;
    versionRef.current = version;
    applyCopy(value);
  }, [value, version, applyCopy]);

  // A page restored from the back-forward cache keeps running, so `pageshow`
  // clears the hidden flag that `pagehide` set.
  useEffect(() => {
    const handlePageHide = () => {
      pageHiddenRef.current = true;
      void flush();
    };
    const handlePageShow = () => {
      pageHiddenRef.current = false;
    };
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [flush]);

  // Development StrictMode runs this cleanup and the effect again, so the
  // effect sets the flag back rather than relying on the initial value.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      flushIfDirty();
    };
  }, [flushIfDirty]);

  return { value: copy, change, flush, retry, discard, status, error };
}
