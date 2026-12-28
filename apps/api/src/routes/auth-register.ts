// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /v1/auth registration surface (WS-D.1.4a, WS-D.1.2): passkey-FIRST signup (the
// primary path — a passkey-only account with no email), email registration (the
// account exists only once the emailed code is entered), and
// the email-factor verify/resend/add flows that let a registered or passkey-only
// account confirm or attach an email.  Passwordless throughout.
import { randomUUID } from 'node:crypto';
import {
  adultDeclarationSchema,
  authSessionResultSchema,
  defaultPersonalizationSettings,
  defaultPrivacySettings,
  emailRegisterRequestSchema,
  emailSchema,
  emailVerifyRequestSchema,
  handleSchema,
  powCaptchaDisabledSchema,
  powSolutionSchema,
  registrationAcceptedSchema,
  webauthnRegisterVerifyRequestSchema,
} from '@licio/shared';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import {
  canResend,
  EMAIL_OTP_TTL_MS,
  startEmailRegistration,
  startEmailVerification,
  verifyEmailFactor,
  verifyEmailRegistration,
} from '../identity/email-otp.js';
import {
  isPowCaptchaEnabled,
  issuePowChallenge,
  SignupPressure,
  verifyPowSolution,
} from '../identity/pow-captcha.js';
import type { IdentityServices } from '../identity/services.js';
import { buildSessionCookie, readSessionToken, rotateSession } from '../identity/sessions.js';
import { createRegistrationOptions, verifyRegistration } from '../identity/webauthn.js';
import { isUniqueViolation } from '../lib/pg-errors.js';
import { FixedWindowBudget, refuseWhenSpent } from '../lib/rate-limit.js';
import { zValidator } from '../lib/validate.js';
import { type AuthEnv, authMiddleware, requireStepUp } from '../middleware/auth.js';
import {
  ATTEMPT_COOKIES,
  accountRefForEmail,
  buildAttemptCookie,
  clearAttemptCookie,
  deliverMail,
  err,
  finalizeLogin,
  loginDenialResponse,
  publicUser,
  readAttempt,
} from './auth-support.js';

const PENDING_SIGNUP_TTL_MS = 5 * 60_000;
const pendingKey = (attemptId: string) => `pksignup:${attemptId}`;
const pendingEmailKey = (attemptId: string) => `emsignup:${attemptId}`;

const passkeySignupRequestSchema = z
  .object({
    handle: handleSchema,
    display_name: z.string().min(1).max(80),
    /** The 18+ declaration made at the first-entry gate (SPEC §19.4). */
    adult_declared: adultDeclarationSchema,
    /** Solved sign-up proof-of-work (WS-D bot-prevention layer 1); required
     *  whenever the gate is enabled — checked before any store work. */
    captcha: powSolutionSchema.optional(),
  })
  .strict();

const emailAddRequestSchema = z.object({ email: emailSchema }).strict();

// The ephemeral store hands back an opaque string; validate the JSON on read
// so a corrupted/forged pending record cannot reach account creation via a bare
// cast.  The type is derived from the schema so the two never drift.
const pendingSignupSchema = z
  .object({
    handle: handleSchema,
    displayName: z.string().min(1).max(80),
  })
  .strict();
type PendingSignup = z.infer<typeof pendingSignupSchema>;

/** The email twin.  `email` is here for the development shortcut; the real path
 *  takes the address from the code record, which is what the code proved. */
const pendingEmailSignupSchema = pendingSignupSchema.extend({ email: emailSchema }).strict();
type PendingEmailSignup = z.infer<typeof pendingEmailSignupSchema>;

async function takePendingEmailSignup(
  services: IdentityServices,
  attemptId: string,
): Promise<PendingEmailSignup | null> {
  const raw = await services.challenges.take(pendingEmailKey(attemptId));
  if (!raw) return null;
  try {
    return pendingEmailSignupSchema.safeParse(JSON.parse(raw)).data ?? null;
  } catch {
    return null;
  }
}

type SignupRefusal = 'handle_taken' | 'email_taken';

/** Which of the two names, if either, already belongs to an account. */
async function signupRefusal(
  store: Pick<IdentityServices['store'], 'getUserByHandle' | 'getUserByEmail'>,
  signup: { handle: string; email: string },
): Promise<SignupRefusal | null> {
  if (await store.getUserByEmail(signup.email)) return 'email_taken';
  if (await store.getUserByHandle(signup.handle)) return 'handle_taken';
  return null;
}

/**
 * Create the account a completed email registration asked for, and sign it in.
 *
 * Both names are checked again, because minutes passed since the form was sent.
 * A refusal here tells the caller nothing they may not know: they have just
 * proved that they read this mailbox.
 */
async function completeEmailSignup(
  services: IdentityServices,
  c: Context<AuthEnv>,
  signup: PendingEmailSignup,
) {
  const create = () =>
    services.transact(async (tx) => {
      const refusal = await signupRefusal(tx.store, signup);
      if (refusal !== null) return refusal;
      const user = await tx.store.createUser({
        handle: signup.handle,
        displayName: signup.displayName,
        email: signup.email,
        accountState: 'active',
        locale: null,
        privacySettings: defaultPrivacySettings(),
        personalizationSettings: defaultPersonalizationSettings(),
        roles: ['user'],
      });
      await tx.store.setAuth(user.userId, {
        emailVerified: true,
        emailVerifiedAt: new Date().toISOString(),
      });
      await tx.audit.append({
        actorUserId: user.userId,
        eventType: 'auth_method_add',
        context: { auth_method: 'email_otp' },
      });
      return user;
    });
  const created = await create().catch(async (error: unknown) => {
    // Another sign-up took one of the names between the check and the insert.
    if (!isUniqueViolation(error)) throw error;
    const refusal = await signupRefusal(services.store, signup);
    if (refusal === null) throw error;
    return refusal;
  });
  c.header('Set-Cookie', clearAttemptCookie(ATTEMPT_COOKIES.emailSignup), { append: true });
  if (created === 'handle_taken') {
    return c.json(err('handle_taken', 'That handle is unavailable.'), 409);
  }
  if (created === 'email_taken') {
    return c.json(err('email_taken', 'That email already has an account.'), 409);
  }
  const fin = await finalizeLogin(services, c, {
    userId: created.userId,
    authMethod: 'email_otp',
    credentialRef: null,
    rememberMe: false,
  });
  if (!fin.ok) return c.json(loginDenialResponse(fin.code), 403);
  c.header('Set-Cookie', buildSessionCookie(fin.session.token, fin.session.maxAgeSec), {
    append: true,
  });
  return c.json(
    authSessionResultSchema.parse({ status: 'authenticated', user: publicUser(created) }),
  );
}

/**
 * Tell the owner of `email` that somebody else tried to use it, at most once a
 * minute.  Callers hand the whole thing to `deliverMail`, cooldown included, so
 * that none of it is on the response path.
 */
async function noticeOwner(services: IdentityServices, email: string, kind: string): Promise<void> {
  if (await canResend(services.otp, `notice:${accountRefForEmail(services, email)}`)) {
    await services.mailer.sendNotice(email, kind);
  }
}

/**
 * Send the code that confirms `target` as `userId`'s address.  When it belongs to
 * somebody else its owner gets a notice and the code goes nowhere, and the caller
 * cannot tell the two apart: the code is minted and stored either way.
 */
async function sendAddressCode(
  services: IdentityServices,
  userId: string,
  target: string,
  kind: string,
): Promise<void> {
  const holder = await services.store.getUserByEmail(target);
  const { code } = await startEmailVerification(services.otp, userId, target);
  deliverMail(
    holder && holder.userId !== userId
      ? noticeOwner(services, target, 'duplicate_email_add')
      : services.mailer.sendCode(target, code, 'verify'),
    kind,
  );
}

export function createRegisterRoutes(resolve: () => IdentityServices) {
  // GLOBAL (identity-free) budget on unauthenticated ACCOUNT CREATION: bounds
  // signup spam per process without reading anything about the requester (§19.1).
  // The duplicate-email notice additionally sits under a per-mailbox cooldown.
  //
  // Only a request that carries a SOLVED puzzle spends it.  Spending it on every
  // request let one client send 120 junk bodies a minute and shut everyone else
  // out for nothing.  For the same reason the puzzle endpoint has no budget at
  // all: issuing one is two random draws and two hashes and stores nothing, and
  // a budget there would be the same lockout one step earlier.
  const signupBudget = new FixedWindowBudget({ limit: 120, windowMs: 60_000 });
  const signupLimit = refuseWhenSpent(signupBudget);
  // Bot-prevention layer 1: the sign-up proof-of-work gate.  Every account-
  // minting entry point below requires a solved, single-use challenge BEFORE
  // any store lookup or mail send, so bulk registration pays CPU per account.
  // Difficulty scales with process-wide sign-up pressure (identity-free).
  const signupPressure = new SignupPressure();
  const admitSignup = async (
    services: IdentityServices,
    captcha: Parameters<typeof verifyPowSolution>[3],
  ) => {
    const pow = await verifyPowSolution(
      services.challenges,
      services.config.masterSecret,
      services.config.signupPow,
      captcha,
    );
    if (!pow.ok) {
      return {
        ok: false,
        status: 403,
        error: err(pow.code, 'Sign-up verification required.'),
      } as const;
    }
    signupPressure.record();
    // `signupLimit` has already refused a request that arrived with nothing
    // left.  This catches the ones that arrived together for the last units.
    if (!signupBudget.spend()) {
      return {
        ok: false,
        status: 429,
        error: err('rate_limited', 'Too many attempts. Try again later.'),
      } as const;
    }
    return { ok: true } as const;
  };
  return (
    new Hono<AuthEnv>()
      // --- Sign-up proof-of-work challenge (WS-D bot-prevention layer 1) ----
      // POST (not GET): every response is a fresh puzzle that must never be
      // cached, and the CSRF middleware Origin-checks POSTs to /v1/auth/*. When the
      // gate is DISABLED (SIGNUP_POW_MAX_NUMBER=0, the operator opt-out) this
      // issues NO puzzle and returns the disabled sentinel — the client then
      // attaches no captcha and the redeem endpoints verify it as a no-op.
      // (Issuing here would throw: max_number 0 fails the schema's `.positive()`.)
      .post('/captcha/challenge', (c) => {
        const services = resolve();
        if (!isPowCaptchaEnabled(services.config.signupPow)) {
          return c.json(powCaptchaDisabledSchema.parse({ disabled: true }));
        }
        const challenge = issuePowChallenge(
          services.config.masterSecret,
          services.config.signupPow,
          { pressure: signupPressure },
        );
        // issuePowChallenge already returns a schema-validated PowChallenge.
        return c.json(challenge);
      })

      // --- Passkey-FIRST signup (WebAuthn primary) --------------------------
      .post(
        '/webauthn/signup/options',
        signupLimit,
        zValidator('json', passkeySignupRequestSchema),
        async (c) => {
          const services = resolve();
          const body = c.req.valid('json');
          // Proof-of-work FIRST: nothing downstream (store lookups, challenge
          // minting) is reachable without paying the per-account CPU cost.
          const admitted = await admitSignup(services, body.captcha);
          if (!admitted.ok) return c.json(admitted.error, admitted.status);
          if (await services.store.getUserByHandle(body.handle)) {
            return c.json(err('handle_taken', 'That handle is unavailable.'), 409);
          }
          // A temporary id binds the WebAuthn challenge to this signup attempt; the
          // real user row is created only on a verified attestation.
          const attemptId = randomUUID();
          const pending: PendingSignup = {
            handle: body.handle,
            displayName: body.display_name,
          };
          await services.challenges.set(
            pendingKey(attemptId),
            JSON.stringify(pending),
            PENDING_SIGNUP_TTL_MS,
          );
          const options = await createRegistrationOptions(
            services.challenges,
            services.config.webauthn,
            {
              userId: attemptId,
              userName: body.handle,
              userDisplayName: body.display_name,
              existingCredentials: [],
            },
          );
          c.header('Set-Cookie', buildAttemptCookie(ATTEMPT_COOKIES.passkeySignup, attemptId), {
            append: true,
          });
          return c.json(options);
        },
      )

      .post(
        '/webauthn/signup/verify',
        zValidator('json', webauthnRegisterVerifyRequestSchema),
        async (c) => {
          const services = resolve();
          const attemptId = readAttempt(c.req.header('cookie'), ATTEMPT_COOKIES.passkeySignup);
          if (!attemptId)
            return c.json(err('registration_failed', 'Could not register passkey.'), 400);
          const rawPending = await services.challenges.take(pendingKey(attemptId));
          if (!rawPending) return c.json(err('registration_failed', 'Signup expired.'), 400);
          let pending: PendingSignup;
          try {
            const parsed = pendingSignupSchema.safeParse(JSON.parse(rawPending));
            if (!parsed.success) return c.json(err('registration_failed', 'Signup expired.'), 400);
            pending = parsed.data;
          } catch {
            return c.json(err('registration_failed', 'Signup expired.'), 400);
          }
          if (await services.store.getUserByHandle(pending.handle)) {
            return c.json(err('handle_taken', 'That handle is unavailable.'), 409);
          }

          const { response, device_name } = c.req.valid('json');
          const result = await verifyRegistration(services.challenges, services.config.webauthn, {
            userId: attemptId,
            response: response as RegistrationResponseJSON,
          });
          if (!result.ok)
            return c.json(err('registration_failed', 'Could not register passkey.'), 400);

          // ONE UNIT: the account, the passkey that is its only way in, and the
          // record of it. A failure between the first two left an account nobody
          // — including its owner — could ever sign into.
          const user = await services.transact(async (tx) => {
            const created = await tx.store.createUser({
              handle: pending.handle,
              displayName: pending.displayName,
              email: null,
              accountState: 'active',
              locale: null,
              privacySettings: defaultPrivacySettings(),
              personalizationSettings: defaultPersonalizationSettings(),
              roles: ['user'],
            });
            await tx.store.addWebauthn({
              credentialId: result.credential.credentialId,
              userId: created.userId,
              publicKey: result.credential.publicKey,
              counter: result.credential.counter,
              deviceType: result.credential.deviceType,
              deviceName: device_name ?? null,
              transports: result.credential.transports,
              backedUp: result.credential.backedUp,
              createdAt: new Date().toISOString(),
              lastUsedAt: null,
            });
            await tx.audit.append({
              actorUserId: created.userId,
              eventType: 'auth_method_add',
              context: { auth_method: 'webauthn' },
            });
            return created;
          });
          const fin = await finalizeLogin(services, c, {
            userId: user.userId,
            authMethod: 'webauthn',
            credentialRef: result.credential.credentialId,
            rememberMe: true,
          });
          if (!fin.ok) return c.json(loginDenialResponse(fin.code), 403);
          const created = fin.session;
          c.header('Set-Cookie', clearAttemptCookie(ATTEMPT_COOKIES.passkeySignup), {
            append: true,
          });
          c.header('Set-Cookie', buildSessionCookie(created.token, created.maxAgeSec), {
            append: true,
          });
          return c.json(
            authSessionResultSchema.parse({ status: 'authenticated', user: publicUser(user) }),
          );
        },
      )

      // --- Passwordless email registration -----------------------------------
      //
      // No account is made here, and the answer never says whether the address
      // already has one (JUL-068).  A new address is mailed a code; the owner of a
      // known one is mailed a notice.  Everything the caller can see is the same:
      // the body, the headers, the attempt cookie, the pending record, the cooldown
      // and the work done before the answer.  The handle is not claimed either, or
      // asking for it a second time would tell the two apart.
      .post('/register', signupLimit, zValidator('json', emailRegisterRequestSchema), async (c) => {
        const services = resolve();
        const body = c.req.valid('json');
        // Proof-of-work FIRST, so an unpaid request sends no mail.
        const admitted = await admitSignup(services, body.captcha);
        if (!admitted.ok) return c.json(admitted.error, admitted.status);
        // Handles are public, so this one may be answered.
        if (await services.store.getUserByHandle(body.handle)) {
          return c.json(err('handle_taken', 'That handle is unavailable.'), 409);
        }
        // One message a minute to any mailbox, known or not.
        if (
          !(await canResend(services.otp, `register:${accountRefForEmail(services, body.email)}`))
        ) {
          return c.json(err('cooldown', 'Please wait before requesting another code.'), 429);
        }
        const known = (await services.store.getUserByEmail(body.email)) !== null;
        const attemptId = randomUUID();
        const pending: PendingEmailSignup = {
          handle: body.handle,
          displayName: body.display_name,
          email: body.email,
        };
        await services.challenges.set(
          pendingEmailKey(attemptId),
          JSON.stringify(pending),
          EMAIL_OTP_TTL_MS,
        );
        const { code } = await startEmailRegistration(services.otp, attemptId, body.email);
        deliverMail(
          known
            ? noticeOwner(services, body.email, 'duplicate_registration')
            : services.mailer.sendCode(body.email, code, 'verify'),
          'register',
        );
        c.header('Set-Cookie', buildAttemptCookie(ATTEMPT_COOKIES.emailSignup, attemptId), {
          append: true,
        });
        return c.json(registrationAcceptedSchema.parse({ status: 'accepted' }));
      })

      // The emailed code creates the account and signs it in.  For a known address
      // the code was sent to nobody, so every guess is simply a wrong code.
      .post('/register/verify', zValidator('json', emailVerifyRequestSchema), async (c) => {
        const services = resolve();
        const invalid = () => c.json(err('invalid_code', 'Invalid or expired code.'), 400);
        const attemptId = readAttempt(c.req.header('cookie'), ATTEMPT_COOKIES.emailSignup);
        if (!attemptId) return invalid();
        const result = await verifyEmailRegistration(
          services.otp,
          attemptId,
          c.req.valid('json').code,
        );
        if (!result.ok) return invalid();
        const pending = await takePendingEmailSignup(services, attemptId);
        if (!pending) return invalid();
        return completeEmailSignup(services, c, { ...pending, email: result.target });
      })

      // --- Email factor verify / resend / add (authenticated) ---------------
      .post(
        '/email/verify',
        authMiddleware(resolve),
        zValidator('json', z.object({ code: z.string().trim().min(1) })),
        async (c) => {
          const services = resolve();
          const auth = c.get('auth');
          if (!auth) return c.json(err('unauthenticated', 'Authentication required'), 401);
          const result = await verifyEmailFactor(
            services.otp,
            auth.userId,
            c.req.valid('json').code,
          );
          if (!result.ok) return c.json(err('invalid_code', 'Invalid or expired code.'), 400);
          const now = new Date().toISOString();
          const pending = (await services.store.getAuth(auth.userId))?.pendingEmail ?? null;
          // The consumed code is bound to the address it was delivered to.  A
          // pending change is confirmed ONLY by a code sent to the pending
          // address; confirming the on-file email requires a code sent to it.
          // This blocks promoting a DIFFERENT address with a code that only
          // proved control of the current one (WS-D.1.4b).
          const confirmedAddress =
            pending ?? (await services.store.getUser(auth.userId))?.email ?? null;
          if (confirmedAddress === null || result.target !== confirmedAddress) {
            return c.json(err('invalid_code', 'Invalid or expired code.'), 400);
          }
          if (pending) {
            // Promote the staged address.  Re-check uniqueness at confirm time so a
            // concurrent claim of the same email can't be force-promoted past the
            // unique index (the in-memory store does not enforce it on write).
            const holder = await services.store.getUserByEmail(pending);
            if (holder && holder.userId !== auth.userId) {
              await services.store.setAuth(auth.userId, { pendingEmail: null });
              return c.json(err('email_taken', 'That email is no longer available.'), 409);
            }
            // Promoting the address, marking it verified and recording the new
            // sign-in method are one fact — and the first two apart leave an
            // account whose email is set while `emailVerified` says otherwise.
            await services.transact(async (tx) => {
              await tx.store.updateUser(auth.userId, { email: pending });
              await tx.store.setAuth(auth.userId, {
                emailVerified: true,
                emailVerifiedAt: now,
                pendingEmail: null,
              });
              await tx.audit.append({
                actorUserId: auth.userId,
                eventType: 'auth_method_add',
                context: { auth_method: 'email_otp' },
              });
            });
          } else {
            await services.transact(async (tx) => {
              await tx.store.setAuth(auth.userId, {
                emailVerified: true,
                emailVerifiedAt: now,
              });
              await tx.audit.append({
                actorUserId: auth.userId,
                eventType: 'auth_method_add',
                context: { auth_method: 'email_otp' },
              });
            });
          }
          // Privilege change ⇒ rotate the session id (WS-D.1.3e).
          const token = readSessionToken(c.req.header('cookie'));
          const rotated = token ? await rotateSession(services.sessions, token) : null;
          if (rotated) {
            c.header('Set-Cookie', buildSessionCookie(rotated.token, rotated.maxAgeSec), {
              append: true,
            });
          }
          return c.json({ status: 'verified' as const });
        },
      )

      .post('/email/resend', authMiddleware(resolve), async (c) => {
        const services = resolve();
        const auth = c.get('auth');
        if (!auth) return c.json(err('unauthenticated', 'Authentication required'), 401);
        const user = await services.store.getUser(auth.userId);
        const authRow = await services.store.getAuth(auth.userId);
        // THE STAGED ADDRESS FIRST, when there is one.  `/email/add` stages a
        // `pendingEmail` and sends its code DETACHED, so an SES fault leaves the
        // address staged and the code undelivered — and this route used to send
        // only to the address ON FILE and refuse outright whenever that factor
        // was already verified.  A member changing an already-verified email was
        // therefore waiting for a code that was never sent, with the advertised
        // resend path answering `not_applicable`: the one state in which resend
        // is most obviously needed was the one it excluded.
        const target = authRow?.pendingEmail ?? user?.email ?? null;
        const staged = authRow?.pendingEmail != null;
        if (target === null || (!staged && authRow?.emailVerified)) {
          return c.json(err('not_applicable', 'No unverified email on file.'), 400);
        }
        const accountRef = `resend:${auth.userId}`;
        if (!(await canResend(services.otp, accountRef))) {
          return c.json(err('cooldown', 'Please wait before requesting another code.'), 429);
        }
        // The cooldown above is the real bound; the send itself is best-effort
        // and off the response path (an SES fault must not 500 a resend the
        // caller would then have to wait out the cooldown to retry).
        await sendAddressCode(services, auth.userId, target, 'email_resend');
        return c.json({ status: 'sent' as const });
      })

      .post(
        '/email/add',
        authMiddleware(resolve),
        requireStepUp(),
        zValidator('json', emailAddRequestSchema),
        async (c) => {
          const services = resolve();
          const auth = c.get('auth');
          if (!auth) return c.json(err('unauthenticated', 'Authentication required'), 401);
          const { email } = c.req.valid('json');
          // STAGE the new address as pending — do NOT touch the current (possibly
          // only) verified email until the new one proves control on /email/verify.
          // This keeps an email-only account from being stranded by a typo (the
          // last-verified-method invariant the removal endpoints already enforce).
          //
          // Staged for a TAKEN address as well: the credentials list shows whether a
          // change is pending, so skipping it would say that the address has an
          // account.  Its code is sent to nobody, so it can never be confirmed.
          await services.store.setAuth(auth.userId, { pendingEmail: email });
          await sendAddressCode(services, auth.userId, email, 'email_add_verify');
          return c.json({ status: 'sent' as const });
        },
      )

      // --- DEVELOPMENT ONLY: finish a registration without its code -----------
      // Local development has no mail server, so the code is only in the API log.
      // This completes the sign-up this browser has pending without it.
      //
      // FAIL-CLOSED: the gate ALLOWLISTS an explicit development/test NODE_ENV.
      // Production, a staging/preview environment, or an UNSET NODE_ENV all read
      // 404, so the route is indistinguishable from "not found" on any deployed
      // environment (an allowlist, not merely "deny production"). The calling
      // control is ALSO gated to `import.meta.env.DEV` in the client.
      .post(
        '/dev/verify',
        async (c, next) => {
          const nodeEnv = process.env['NODE_ENV'];
          if (nodeEnv !== 'development' && nodeEnv !== 'test') {
            return c.json(err('not_found', 'Not found.'), 404);
          }
          await next();
          return;
        },
        async (c) => {
          const services = resolve();
          const attemptId = readAttempt(c.req.header('cookie'), ATTEMPT_COOKIES.emailSignup);
          const pending = attemptId ? await takePendingEmailSignup(services, attemptId) : null;
          if (!pending) return c.json(err('not_applicable', 'No sign-up is pending.'), 400);
          return completeEmailSignup(services, c, pending);
        },
      )
  );
}
