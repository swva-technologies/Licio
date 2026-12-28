// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The email registration flow for route tests, driven the way a browser drives it:
// ask, read the emailed code, redeem it.
import type { RecordingMailer } from '../identity/services.js';
import { signupCaptcha } from './pow-test-helpers.js';

interface App {
  request: (input: string, init?: RequestInit) => Response | Promise<Response>;
}

const JSON_HEADERS = { 'content-type': 'application/json' };

export function cookieOf(res: Response, name: string): string {
  for (const header of res.headers.getSetCookie()) {
    const value = header.match(new RegExp(`^${name}=([^;]+)`))?.[1];
    if (value) return `${name}=${value}`;
  }
  return '';
}

/** Send the registration form with a solved puzzle. */
export async function requestEmailSignup(
  app: App,
  signup: { email: string; handle: string },
): Promise<Response> {
  return app.request('/v1/auth/register', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      handle: signup.handle,
      display_name: signup.handle,
      email: signup.email,
      adult_declared: true,
      captcha: await signupCaptcha(app),
    }),
  });
}

/** Present `code` for the registration that `accepted` started. */
export async function redeemEmailSignup(
  app: App,
  accepted: Response,
  code: string,
): Promise<Response> {
  return app.request('/v1/auth/register/verify', {
    method: 'POST',
    headers: { ...JSON_HEADERS, cookie: cookieOf(accepted, '__Host-emsignup') },
    body: JSON.stringify({ code }),
  });
}

/** Register with an email and return the new account's session cookie. */
export async function signUpWithEmail(
  app: App,
  mailer: RecordingMailer,
  signup: { email: string; handle: string },
): Promise<string> {
  const accepted = await requestEmailSignup(app, signup);
  const code = mailer.codes.filter((sent) => sent.to === signup.email).at(-1)?.code ?? '';
  const sid = cookieOf(await redeemEmailSignup(app, accepted, code), '__Host-sid');
  if (sid === '') throw new Error('email sign-up did not produce a session');
  return sid;
}
