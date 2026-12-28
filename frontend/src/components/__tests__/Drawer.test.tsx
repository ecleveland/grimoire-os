import { describe, it, expect, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import Drawer from '../Drawer';
import DropdownMenu from '../DropdownMenu';

describe('Drawer', () => {
  describe('rendering', () => {
    it('renders nothing when closed', () => {
      render(
        <Drawer open={false} onClose={() => {}} label="Spells">
          <p>body</p>
        </Drawer>
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.queryByTestId('drawer-overlay')).not.toBeInTheDocument();
    });

    it('renders the header and children when open', () => {
      render(
        <Drawer open onClose={() => {}} label="Spells" header={<h2>Prepared spells</h2>}>
          <p>drawer body</p>
        </Drawer>
      );
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Prepared spells' })).toBeInTheDocument();
      expect(screen.getByText('drawer body')).toBeInTheDocument();
    });

    it('exposes aria-modal and aria-label', () => {
      render(
        <Drawer open onClose={() => {}} label="Spells">
          <p>body</p>
        </Drawer>
      );
      const dialog = screen.getByRole('dialog');
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      expect(dialog).toHaveAttribute('aria-label', 'Spells');
    });

    it('uses a custom test id for the backdrop', () => {
      render(
        <Drawer open onClose={() => {}} label="Spells" testId="spell-drawer">
          <p>body</p>
        </Drawer>
      );
      expect(screen.getByTestId('spell-drawer')).toBeInTheDocument();
      expect(screen.queryByTestId('drawer-overlay')).not.toBeInTheDocument();
    });

    it('fills a narrow viewport and caps its width from the sm breakpoint', () => {
      render(
        <Drawer open onClose={() => {}} label="Spells">
          <p>body</p>
        </Drawer>
      );
      const dialog = screen.getByRole('dialog');
      expect(dialog).toHaveClass('h-full', 'w-full', 'sm:max-w-md');
    });
  });

  describe('close interactions', () => {
    it('calls onClose when the close button is clicked', async () => {
      const onClose = vi.fn();
      const user = userEvent.setup();
      render(
        <Drawer open onClose={onClose} label="Spells">
          <p>body</p>
        </Drawer>
      );
      await user.click(screen.getByRole('button', { name: 'Close' }));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('closes on Escape', async () => {
      const onClose = vi.fn();
      const user = userEvent.setup();
      render(
        <Drawer open onClose={onClose} label="Spells">
          <p>body</p>
        </Drawer>
      );
      await user.keyboard('{Escape}');
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('stays open on an Escape that a control inside already handled (VEG-711)', async () => {
      const onClose = vi.fn();
      const user = userEvent.setup();
      render(
        <Drawer open onClose={onClose} label="Spells">
          <button onKeyDown={e => e.preventDefault()}>handles keys</button>
        </Drawer>
      );
      act(() => screen.getByRole('button', { name: 'handles keys' }).focus());
      await user.keyboard('{Escape}');
      expect(onClose).not.toHaveBeenCalled();
    });

    it('closes an open menu on the first Escape and the drawer on the second (VEG-711)', async () => {
      const onClose = vi.fn();
      const user = userEvent.setup();
      render(
        <Drawer open onClose={onClose} label="Spells">
          <DropdownMenu label="Options" items={[{ label: 'Mark', onSelect: () => {} }]} />
        </Drawer>
      );
      await user.click(screen.getByRole('button', { name: /Options/ }));
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
      await user.keyboard('{Escape}');
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('ignores other keys', async () => {
      const onClose = vi.fn();
      const user = userEvent.setup();
      render(
        <Drawer open onClose={onClose} label="Spells">
          <p>body</p>
        </Drawer>
      );
      await user.keyboard('a');
      expect(onClose).not.toHaveBeenCalled();
    });

    it('closes when the backdrop is clicked', async () => {
      const onClose = vi.fn();
      const user = userEvent.setup();
      render(
        <Drawer open onClose={onClose} label="Spells">
          <p>body</p>
        </Drawer>
      );
      await user.click(screen.getByTestId('drawer-overlay'));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('does not close when clicking inside the panel', async () => {
      const onClose = vi.fn();
      const user = userEvent.setup();
      render(
        <Drawer open onClose={onClose} label="Spells">
          <p>inside content</p>
        </Drawer>
      );
      await user.click(screen.getByText('inside content'));
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  describe('focus management', () => {
    it('moves focus to the close button on open', () => {
      render(
        <Drawer open onClose={() => {}} label="Spells">
          <button>inside</button>
        </Drawer>
      );
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
    });

    it('wraps focus from the start sentinel to the last focusable element', () => {
      const { container } = render(
        <Drawer open onClose={() => {}} label="Spells">
          <button>first</button>
          <button>last</button>
        </Drawer>
      );
      const start = container.querySelector<HTMLElement>('[data-drawer-sentinel="start"]');
      act(() => start?.focus());
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'last' }));
    });

    it('wraps focus from the end sentinel to the close button', () => {
      const { container } = render(
        <Drawer open onClose={() => {}} label="Spells">
          <button>first</button>
          <button>last</button>
        </Drawer>
      );
      const end = container.querySelector<HTMLElement>('[data-drawer-sentinel="end"]');
      act(() => end?.focus());
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
    });

    it('returns focus to the opener when closed', async () => {
      const Wrapper = () => {
        const [open, setOpen] = useState(false);
        return (
          <>
            <button onClick={() => setOpen(true)}>Open</button>
            <Drawer open={open} onClose={() => setOpen(false)} label="Spells">
              <p>body</p>
            </Drawer>
          </>
        );
      };
      const user = userEvent.setup();
      render(<Wrapper />);
      const opener = screen.getByRole('button', { name: 'Open' });
      await user.click(opener);
      expect(document.activeElement).not.toBe(opener);
      await user.keyboard('{Escape}');
      expect(document.activeElement).toBe(opener);
    });

    it('leaves focus alone on close when the opener is gone', async () => {
      const Wrapper = () => {
        const [open, setOpen] = useState(false);
        const [showOpener, setShowOpener] = useState(true);
        return (
          <>
            {showOpener && (
              <button
                onClick={() => {
                  setOpen(true);
                }}
              >
                Open
              </button>
            )}
            <Drawer open={open} onClose={() => setOpen(false)} label="Spells">
              <button onClick={() => setShowOpener(false)}>Remove opener</button>
            </Drawer>
          </>
        );
      };
      const user = userEvent.setup();
      render(<Wrapper />);
      await user.click(screen.getByRole('button', { name: 'Open' }));
      await user.click(screen.getByRole('button', { name: 'Remove opener' }));
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(document.body);
    });
  });
});
