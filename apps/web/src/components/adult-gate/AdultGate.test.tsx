// SPDX-License-Identifier: AGPL-3.0-or-later
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkA11y } from '../../test/axe.js';

const KEY = 'licio:adult';

/** The gate as a fresh page load sees it: the store reads storage at import. */
async function loadGate(stored?: string) {
  if (stored !== undefined) localStorage.setItem(KEY, stored);
  vi.resetModules();
  const { AdultGate } = await import('./index.js');
  const Content = vi.fn(() => <p>the site</p>);
  const view = render(
    <AdultGate>
      <Content />
    </AdultGate>,
  );
  return { ...view, Content };
}

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe('AdultGate', () => {
  it('asks a browser that has not answered, and renders nothing of the site', async () => {
    const { Content, container } = await loadGate();
    expect(screen.getByRole('heading', { name: 'Licio is for adults' })).toBeInTheDocument();
    expect(Content).not.toHaveBeenCalled();
    await checkA11y(container);
  });

  it('lets a declared adult in and remembers it', async () => {
    const first = await loadGate();
    fireEvent.click(screen.getByRole('button', { name: 'I am 18 or older' }));
    expect(screen.getByText('the site')).toBeInTheDocument();
    first.unmount();
    await loadGate();
    expect(screen.getByText('the site')).toBeInTheDocument();
  });

  it('keeps a reader under 18 out, stores nothing, and lets a slip be corrected', async () => {
    const { Content, container } = await loadGate();
    fireEvent.click(screen.getByRole('button', { name: 'I am under 18' }));
    expect(screen.getByRole('heading', { name: 'You can’t use Licio yet' })).toHaveFocus();
    expect(Content).not.toHaveBeenCalled();
    expect(localStorage.getItem(KEY)).toBeNull();
    await checkA11y(container);
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(screen.getByRole('heading', { name: 'Licio is for adults' })).toHaveFocus();
  });

  it.each([
    ['corrupt JSON', '{'],
    ['a stored refusal', JSON.stringify({ version: 1, state: { declared: false } })],
    ['another version', JSON.stringify({ version: 0, state: { declared: true } })],
  ])('asks again on %s', async (_name, stored) => {
    const { Content } = await loadGate(stored);
    expect(screen.getByRole('button', { name: 'I am 18 or older' })).toBeInTheDocument();
    expect(Content).not.toHaveBeenCalled();
  });
});
