// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Creating an account with an email: the form asks for the emailed code whether or
// not the address already had an account, and only the code signs anybody in.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../lib/api.js';

const { registerWithEmail, verifyEmailRegistration, setAuthenticated } = vi.hoisted(() => ({
  registerWithEmail: vi.fn(),
  verifyEmailRegistration: vi.fn(),
  setAuthenticated: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
  useSearch: () => ({}),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children?: ReactNode }) => <a href="#test">{children}</a>,
}));
vi.mock('./usePageFocus.js', () => ({ usePageFocus: vi.fn() }));
vi.mock('../../lib/pow-captcha.js', () => ({ primeSignupCaptcha: vi.fn() }));
vi.mock('../../lib/webauthn.js', () => ({ isWebAuthnAvailable: () => false }));
vi.mock('../../lib/auth-api.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  registerWithEmail,
  verifyEmailRegistration,
}));
vi.mock('../../stores/auth.js', () => ({
  useAuthStore: (selector: (s: unknown) => unknown) =>
    selector({ status: 'unauthenticated', setAuthenticated }),
}));

const { LoginPage } = await import('./auth.js');

const USER = { id: 'u1', handle: 'ada', display_name: 'Ada', account_state: 'active' };
const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

/** Fill in the form and send it. */
async function askForCode(): Promise<void> {
  render(<LoginPage />);
  fireEvent.click(screen.getByRole('tab', { name: 'Create account' }));
  type(/^Handle/, 'ada');
  type(/^Display name/, 'Ada');
  type(/^Email/, 'ada@example.com');
  press('Create account with email');
  await screen.findByLabelText(/^Sign-up code/);
}

beforeEach(() => {
  vi.clearAllMocks();
  registerWithEmail.mockResolvedValue(undefined);
  verifyEmailRegistration.mockResolvedValue(USER);
});

describe('creating an account with an email', () => {
  it('signs in with the emailed code, and not before', async () => {
    await askForCode();
    expect(setAuthenticated).not.toHaveBeenCalled();
    type(/^Sign-up code/, 'ABCD2345');
    press('Create account');
    await waitFor(() => expect(setAuthenticated).toHaveBeenCalledWith(USER));
    expect(verifyEmailRegistration).toHaveBeenCalledWith('ABCD2345');
  });

  it('keeps the code form after a wrong code', async () => {
    await askForCode();
    verifyEmailRegistration.mockRejectedValue(new ApiClientError('invalid_code', 'x', 400));
    type(/^Sign-up code/, 'AAAAAAAA');
    press('Create account');
    expect((await screen.findByRole('alert')).textContent).toMatch(/invalid or expired/);
    expect(screen.getByLabelText(/^Sign-up code/)).toBeTruthy();
  });

  it('goes back to the form, still filled in, when a name was taken meanwhile', async () => {
    await askForCode();
    verifyEmailRegistration.mockRejectedValue(new ApiClientError('handle_taken', 'x', 409));
    type(/^Sign-up code/, 'ABCD2345');
    press('Create account');
    expect((await screen.findByRole('alert')).textContent).toMatch(/handle is unavailable/);
    expect((screen.getByLabelText(/^Handle/) as HTMLInputElement).value).toBe('ada');
  });

  it('sends another code, and lets the reader change their details', async () => {
    await askForCode();
    press('Send another code');
    await screen.findByText('We have sent another email.');
    expect(registerWithEmail).toHaveBeenCalledTimes(2);
    press('Change my details');
    expect((screen.getByLabelText(/^Email/) as HTMLInputElement).value).toBe('ada@example.com');
  });
});
