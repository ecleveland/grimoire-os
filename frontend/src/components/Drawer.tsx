'use client';

import { useCallback, useEffect, useRef, type ReactNode } from 'react';

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  /** Accessible label for the dialog. */
  label: string;
  /** Pinned above the body, beside the close button. It never scrolls. */
  header?: ReactNode;
  /** The scrolling body. */
  children: ReactNode;
  testId?: string;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    el => !el.hasAttribute('inert') && !el.hasAttribute('data-drawer-sentinel')
  );
}

/**
 * A panel that slides in from the right edge and fills a narrow viewport. It
 * has the same accessibility behaviour as Modal: Escape and a backdrop click
 * close it, sentinels trap focus inside, and focus goes back to the opener on
 * close. It renders nothing while closed, so there is no exit animation.
 */
export default function Drawer({ open, onClose, label, header, children, testId }: DrawerProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  // Capture the opener when opening so focus can go back to it on close.
  useEffect(() => {
    if (open) {
      previouslyFocusedRef.current = document.activeElement as HTMLElement | null;
      closeRef.current?.focus();
      return undefined;
    }
    const previous = previouslyFocusedRef.current;
    previouslyFocusedRef.current = null;
    if (previous && document.contains(previous)) {
      previous.focus();
    }
    return undefined;
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // A control inside the drawer, such as an open menu, already used this Escape.
        if (e.defaultPrevented) return;
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const focusFirst = useCallback(() => {
    if (!panelRef.current) return;
    getFocusable(panelRef.current)[0]?.focus();
  }, []);

  const focusLast = useCallback(() => {
    if (!panelRef.current) return;
    const focusables = getFocusable(panelRef.current);
    focusables[focusables.length - 1]?.focus();
  }, []);

  if (!open) return null;

  return (
    <div
      data-testid={testId ?? 'drawer-overlay'}
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex justify-end bg-black/50"
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className="flex h-full w-full flex-col bg-white dark:bg-gray-800 border-l border-gray-200 dark:border-gray-700 shadow-xl sm:max-w-md translate-x-0 transition-transform duration-200 ease-out starting:translate-x-full motion-reduce:transition-none"
      >
        <div tabIndex={0} aria-hidden="true" data-drawer-sentinel="start" onFocus={focusLast} />
        <div className="flex shrink-0 items-start justify-between gap-2 border-b border-gray-200 dark:border-gray-700 p-2 pl-4">
          <div className="min-w-0 flex-1 self-center">{header}</div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-md p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <span aria-hidden="true" className="block text-xl leading-none">
              &times;
            </span>
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-4">{children}</div>
        <div tabIndex={0} aria-hidden="true" data-drawer-sentinel="end" onFocus={focusFirst} />
      </div>
    </div>
  );
}
