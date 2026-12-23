// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The summary a person confirms BEFORE a scanned QR code is imported (§22.3).
import { describe, expect, it } from 'vitest';
import { describeQrPayload } from './index.js';

const text = (value: string): Uint8Array => new TextEncoder().encode(value);

describe('describeQrPayload', () => {
  it('quotes a short printable payload in full', () => {
    expect(describeQrPayload(text('room invite'))).toEqual({
      sizeBytes: 11,
      hint: 'text: “room invite”',
    });
  });

  it('cuts a long payload to its first 24 bytes and says so', () => {
    const { sizeBytes, hint } = describeQrPayload(text('a'.repeat(40)));
    expect(sizeBytes).toBe(40);
    expect(hint).toBe(`text: “${'a'.repeat(24)}…”`);
  });

  it.each([
    ['a control character', Uint8Array.of(0x41, 0x0a, 0x42)],
    ['a byte past ASCII', Uint8Array.of(0x41, 0xe2, 0x80, 0xae)],
  ])('never renders %s', (_name, bytes) => {
    expect(describeQrPayload(bytes).hint).toBe('binary control object');
  });
});
