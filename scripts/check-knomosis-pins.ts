// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.1.1a CI pin gate: validates apps/api/src/knomosis/pin.config.json
// against the same strict schema the runtime loader (apps/api/src/knomosis/
// pin.ts) uses, so a malformed or under-pinned deployment cannot merge.  The
// authoritative rule this enforces at CI time (mirroring the boot-time throw):
// sentinel (all-zero) commit / manifest-hash values are permitted ONLY for
// `environment = local` (the in-memory dev/fake gateway); a testnet /
// capped_production / mature_production deployment carrying sentinels is an
// UNPINNED deployment and FAILS CLOSED here — the M4/M5 "commit + manifest
// pinned per environment" gate (SPEC §30.7 K0, §30.11).
//
// This is a config-only static check; it imports the same zod schema the app
// ships, so the CI gate and the runtime loader can never drift.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  knomosisDeploymentStatusSchema,
  knomosisEnvironmentSchema,
} from '../packages/shared/src/schemas/knomosis-api.js';
import { collectPinProblems, KNOMOSIS_SIGNED_ACTION_TYPES } from './knomosis-pin-checks.js';

const ROOT = resolve(import.meta.dirname, '..');
const PIN_PATH = resolve(ROOT, 'apps/api/src/knomosis/pin.config.json');

// The zod SHAPE schema is duplicated intentionally minimally here so the script has
// no build-order dependency on apps/api; the AUTHORITATIVE schema lives in
// apps/api/src/knomosis/pin.ts and a unit test asserts this file parses under it
// (knomosis-pin-config.test.ts), so drift is caught in CI regardless.  The non-shape
// invariants (incl. the non-retired env/chain uniqueness the runtime superRefine
// enforces) live in the dependency-free `./knomosis-pin-checks.js` so they are unit
// tested directly (`collectPinProblems`).
const lowercaseAddress = z.string().regex(/^0x[0-9a-f]{40}$/);
const hash32 = z.string().regex(/^0x[0-9a-f]{64}$/);
const minorUnits = z.string().regex(/^[1-9]\d{0,18}$/);
const commitHash = z.string().regex(/^[0-9a-f]{40}$/);

const deploymentSchema = z
  .object({
    deployment_id: z.string().uuid(),
    environment: knomosisEnvironmentSchema,
    chain_id: z.number().int().positive(),
    chain_name: z.string().min(1).max(64),
    ledger_deployment_id: z.string().regex(/^([0-9a-f]{2}){1,64}$/),
    resources: z.record(
      z.string().regex(/^[A-Z0-9-]{1,32}$/),
      z.string().regex(/^(0|[1-9]\d{0,19})$/),
    ),
    jury_pool: z
      .object({
        number: z.string().regex(/^[1-9]\d{0,18}$/),
        /** The asset that its deals are paid in. */
        asset: z.string().regex(/^[A-Z0-9-]{1,32}$/),
        largest_deal: minorUnits,
        min_juror_pay: minorUnits,
      })
      .strict(),
    l1_bridge_address: lowercaseAddress,
    runtime_endpoint_ref: z.string().min(1).max(128),
    contract_manifest_hash: hash32,
    abi_manifest_hash: hash32,
    pinned_knomosis_commit: commitHash,
    confirmation_depth: z.number().int().min(0),
    reversibility: z.record(z.enum(KNOMOSIS_SIGNED_ACTION_TYPES), z.string().min(1).max(500)),
    status: knomosisDeploymentStatusSchema,
  })
  .strict();

const pinSchema = z
  .object({
    $comment: z.string().min(1),
    version: z.number().int().min(1),
    validation_memo: z.string().min(1).max(256),
    /** The Knomosis release whose gateway contract this build speaks: equal to
     *  the gateway's `/v1/info` `contractVersion` (checked per call). */
    gateway_contract_version: z.string().regex(/^\d+\.\d+\.\d+$/),
    /** The Knomosis commit of that release: CI takes the signing corpus and the
     *  gateway of the contract test from it. */
    knomosis_commit: commitHash,
    toolchains: z
      .object({
        lean: z.string().min(1).max(64),
        solidity: z.string().min(1).max(64),
        rust: z.string().min(1).max(64),
      })
      .strict(),
    deployments: z.array(deploymentSchema).min(1).max(16),
  })
  .strict();

function main(): void {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(PIN_PATH, 'utf8'));
  } catch (error) {
    console.error(`✗ knomosis pin file unreadable: ${(error as Error).message}`);
    process.exit(1);
  }
  const parsed = pinSchema.safeParse(raw);
  if (!parsed.success) {
    console.error('✗ knomosis pin file failed schema validation:');
    for (const issue of parsed.error.issues) {
      console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
    }
    process.exit(1);
  }

  const problems = collectPinProblems(parsed.data.deployments);
  if (problems.length > 0) {
    console.error('✗ knomosis pin gate failed:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }

  console.log(
    `✓ knomosis pin gate: ${parsed.data.deployments.length} deployment(s) validated (sentinel-only=local)`,
  );
}

// Run as a script, but stay importable by the unit test.
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main();
}
