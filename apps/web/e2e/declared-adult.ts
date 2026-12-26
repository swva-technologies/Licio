// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The browser state of a reader who has answered the first-entry 18+ gate (SPEC
// §19.4).  Every Playwright config starts from it, so a spec sees the app rather
// than the question; `adult-gate.spec.ts` starts without it.  The key and the
// envelope are `apps/web/src/stores/adult-declaration.ts` + `persist.ts`: if either
// changes, that spec and every other one fail on the gate.
export function declaredAdult(origin: string) {
  return {
    cookies: [],
    origins: [
      {
        origin,
        localStorage: [
          { name: 'licio:adult', value: JSON.stringify({ version: 1, state: { declared: true } }) },
        ],
      },
    ],
  };
}
