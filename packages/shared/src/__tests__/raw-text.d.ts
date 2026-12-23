// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Vite's `?raw` import: a file's text.  `@licio/shared` runs in the browser and
// so has no Node types, and a test that needs a fixture unparsed reads it this way.
declare module '*?raw' {
  const text: string;
  export default text;
}
