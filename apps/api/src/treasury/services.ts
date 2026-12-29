// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M services container (the house pattern): the WS-M stores + the composed
// dependency object every treasury/governance service function takes, injectable
// at boot.  Routes read the module singleton via `getTreasuryServices()`; the
// production boot swaps the Postgres adapters in by assignment
// (createDrizzleTreasuryStores); tests build an in-memory container.
//
// WS-L reaches a room's money, proposals and voters through the ports built here
// over the container (`buildRoomTreasuryPort`, `buildRoomLedgerPort`).

import type { GovernanceAdvisory } from '@licio/ai-governance';
import { ledgerTreasuryAccount } from '@licio/shared';
import {
  detectScamPatterns,
  highlightConflictOfInterest,
  summarizeProposal,
} from '../ai-governance/governance-ai.js';
import { tryGetAiGovernanceServices } from '../ai-governance/services.js';
import { buildGovernanceAiDeps } from '../ai-governance/wiring.js';
import { checkGovernanceEligibility } from '../governance/eligibility.js';
import type { GovernanceStores } from '../governance/stores.js';
import { accountRef } from '../identity/crypto.js';
import type {
  RoomLedgerPort,
  RoomTreasuryPort,
  TreasuryObligationsPort,
} from '../knomosis/ports.js';
import { canExpandForRoom } from '../knomosis/reconciliation.js';
import type { KnomosisServices } from '../knomosis/services.js';
import { rollbacksOf } from '../lib/in-memory-rollback.js';
import { InMemoryUnitOfWork } from '../lib/in-memory-unit-of-work.js';
import type { JurorDeps } from './jurors.js';
import { InMemoryJuryDutyStore } from './jury-duty-stores.js';
import { payoutsMade } from './payouts-made.js';
import type { WsmReadinessDeps } from './readiness.js';
import type { Registrar } from './registrar.js';
import { applyRoomEvent, draftRoomAction, type RoomLedgerDeps } from './room-ledger.js';
import {
  InMemoryActionBudgetStore,
  InMemoryAttestationStore,
  InMemoryChallengeStore,
  InMemoryCharterStore,
  InMemoryDealFileStore,
  InMemoryGovernanceProfileStore,
  InMemoryJurorStore,
  InMemoryPaymentIntentStore,
  InMemoryRoomVoterStore,
  InMemorySnapshotStore,
  InMemoryTreasuryStore,
  type TreasuryUnit,
} from './stores.js';
import type { TreasuryReconciliationDeps } from './treasury-reconciliation.js';
import type { MembershipFactsPort, VoterDeps } from './voters.js';

/** Everything the WS-M service functions need, in one injectable bundle. */
export type TreasuryServices = RoomLedgerDeps &
  VoterDeps &
  JurorDeps &
  WsmReadinessDeps &
  TreasuryReconciliationDeps;

/** Where a room's money is: the ledger account of its treasury. */
export function buildRoomTreasuryPort(
  services: Pick<TreasuryServices, 'treasuries' | 'proposals' | 'gateway' | 'now'>,
): RoomTreasuryPort {
  return {
    treasuryFor: async (roomId, deploymentId) => {
      const treasury = await services.treasuries.getByRoom(roomId);
      if (treasury?.deploymentId !== deploymentId) return null;
      return {
        treasuryId: treasury.treasuryId,
        account: ledgerTreasuryAccount(treasury.ledgerRoom),
      };
    },
    paidOut: (roomId, asset, atLeast) => payoutsMade(services, roomId, asset, atLeast),
  };
}

/** What a room's members may sign, and what the ledger's log changes here. */
export function buildRoomLedgerPort(services: TreasuryServices): RoomLedgerPort {
  return {
    draft: (input) => draftRoomAction(services, input),
    onEvent: (deploymentId, event) => applyRoomEvent(services, deploymentId, event),
  };
}

/** WS-L.2.5b: LIVE WS-M obligations for the wallet-unlink check (W12): a member
 *  whose payment is in flight keeps their last wallet until it settles. */
export function buildTreasuryObligationsPort(
  services: Pick<TreasuryServices, 'wallets' | 'intents'>,
): TreasuryObligationsPort {
  return {
    obligationsForWallet: async (walletAccountId) => {
      const wallet = await services.wallets.getById(walletAccountId);
      if (wallet === null) return [];
      const others = (await services.wallets.listByUser(wallet.userId, false)).some(
        (w) => w.unlinkState === 'active' && w.walletAccountId !== walletAccountId,
      );
      if (others || (await services.intents.listActiveByUser(wallet.userId, 1)).length === 0) {
        return [];
      }
      return [
        {
          type: 'pending_payment',
          ref: walletAccountId,
          description: 'A payment intent is still in flight for this account.',
        },
      ];
    },
  };
}

export interface TreasuryServicesInputs {
  knomosis: KnomosisServices;
  governanceStores: GovernanceStores;
  membership: MembershipFactsPort;
  registrar: Registrar;
}

/** Assemble the container from in-memory stores + the given ports. */
export function createInMemoryTreasuryServices(inputs: TreasuryServicesInputs): TreasuryServices {
  const { knomosis } = inputs;
  const rooms = knomosis.rooms;
  const roomMode = knomosis.roomMode;
  if (rooms === null || roomMode === null) {
    throw new Error('Treasury services need the room governance + mode ports wired first');
  }
  const { proposals, governanceAudit } = knomosis;
  const profiles = new InMemoryGovernanceProfileStore();
  const charters = new InMemoryCharterStore();
  const challenges = new InMemoryChallengeStore();
  const budgets = new InMemoryActionBudgetStore();
  const unit = new InMemoryUnitOfWork<TreasuryUnit>(
    { proposals, challenges, budgets, governanceAudit, profiles, charters },
    () => rollbacksOf([proposals, challenges, budgets, governanceAudit, profiles, charters]),
  );
  const jurors = new InMemoryJurorStore();
  const dealFiles = new InMemoryDealFileStore();
  const services: TreasuryServices = {
    transact: (work) => unit.run(work),
    // WS-M stores (production boot swaps Drizzle adapters in by assignment).
    profiles,
    charters,
    treasuries: new InMemoryTreasuryStore(),
    intents: new InMemoryPaymentIntentStore(),
    budgets,
    voters: new InMemoryRoomVoterStore(),
    dealFiles,
    jurors,
    duty: new InMemoryJuryDutyStore(jurors, dealFiles),
    // The boot that has a push service or a model puts them here.
    notifyUser: async () => {},
    shortenCaseFile: async () => null,
    challenges,
    snapshots: new InMemorySnapshotStore(),
    attestations: new InMemoryAttestationStore(),
    // Shipped WS-L/WS-U stores + ports, shared by reference.
    lawPacks: inputs.governanceStores.lawPacks,
    seats: inputs.governanceStores.seats,
    bindings: inputs.governanceStores.bindings,
    models: inputs.governanceStores.models,
    proposals: knomosis.proposals,
    wallets: knomosis.wallets,
    actions: knomosis.actions,
    receipts: knomosis.receipts,
    governanceAudit: knomosis.governanceAudit,
    comprehension: knomosis.comprehension,
    compliance: knomosis.compliance,
    regionResolver: knomosis.regionResolver,
    configStore: knomosis.configStore,
    rooms,
    roomMode,
    identityAudit: knomosis.audit,
    // §28.3 DEPLOYMENT-scope expansion gate.  `canExpandTreasury` shipped with
    // zero callers while five sibling comments reasoned about it as a live
    // control; this is the wiring that makes it one.  Unwired, the readiness
    // gate refuses expansion rather than skipping the check.
    // Scoped to the ROOM's own deployment: a divergence on another active
    // deployment describes an expansion that is not this room's.
    // Reads `services.treasuries` AT CALL TIME, never a captured instance: the
    // production boot swaps the Drizzle adapter onto this field by assignment,
    // so a closure over the constructor's in-memory store would answer from the
    // discarded adapter — the same way the AI container's hand-assigned Drizzle
    // stores were silently skipped.
    canExpandDeployment: async (roomId) =>
      canExpandForRoom({ ...knomosis, treasuries: services.treasuries }, roomId),
    // WS-K.2.2a §24.5 — the advisory pass over a newly published proposal.
    // `buildGovernanceAiDeps` was the one wiring builder with no production
    // caller, so `governance-ai.ts` (the whole §24.5 permitted-capability set:
    // plain-language summary, missing required fields, conflict of interest,
    // scam-pattern language) was reachable from nothing.  `tryGet…` rather than
    // `get…`: a deployment with no AI wired keeps full governance and simply
    // gets no advice, which is what "advisory" has to mean.
    governanceAdvisor: async (input) => {
      const ai = tryGetAiGovernanceServices();
      if (ai === null) return;
      const aiDeps = buildGovernanceAiDeps(ai);
      // PERSIST what the advisor found.  Both calls return a concrete advisory
      // (proposer-is-recipient, scam-associated language) and this caller used
      // to discard the value, so the advice reached no store, no route, and no
      // steward — "advisory" only means anything when someone can read the
      // advice and knowingly ignore it.
      // PERSIST EACH FINDING AS IT IS PRODUCED.  Building the array first meant
      // one rejected check discarded the other's already-computed advisory: the
      // COI flag would be gone while its `AIOutputRecord` remained, so the audit
      // trail showed an assessment that no steward could read.  The outer path
      // catches and returns success — advice is not a precondition of governance
      // — which is exactly why a lost advisory here is silent.
      //
      // Each check is also isolated from the other: a scam-marker list that is
      // temporarily unavailable must not cost the conflict-of-interest finding,
      // and vice versa.  They answer different questions and neither is the
      // other's precondition.
      //
      // THE SUMMARIZER IS ONE OF THEM.  It ran unguarded three lines above this
      // loop, so its failure cost BOTH advisories — the identical loss the
      // isolation was added to prevent, from the same function, and the summary
      // is a §24.5 capability of its own with its own per-capability guard and its
      // own store.  It reaches this list rather than a `try` of its own so there
      // is one place where "a capability failed" is handled, and no fourth
      // capability can be added outside it.  (`summarizeProposal` is now also
      // total with respect to its input, so the attacker-triggerable throw is
      // gone at the source; this is the containment, not the fix.)
      const checks: Array<() => Promise<GovernanceAdvisory | null>> = [
        async () => {
          await summarizeProposal(aiDeps, {
            proposalRef: input.proposalRef,
            fields: input.fields,
          });
          return null; // the summary has its own store; nothing to add here
        },
        ...(input.recipientRef === null
          ? []
          : [
              () =>
                highlightConflictOfInterest(
                  aiDeps,
                  input.proposalRef,
                  input.proposerRef,
                  input.recipientRef as string,
                ),
            ]),
        () => detectScamPatterns(aiDeps, input.proposalRef, input.text),
      ];
      for (const check of checks) {
        try {
          const advisory = await check();
          if (advisory !== null) await ai.governanceAdvisories.put(advisory);
        } catch (error) {
          knomosis.alert?.('governance.advisory.check_failed', {
            proposal_id: input.proposalRef,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    },
    gateway: knomosis.gateway,
    masterSecret: knomosis.masterSecret,
    membership: inputs.membership,
    registrar: inputs.registrar,
    governanceEligibility: checkGovernanceEligibility,
    config: knomosis.config,
    wsmConfig: knomosis.config,
    wsmProposalConfig: knomosis.config,
    reconciliationGraceMs: () => knomosis.config().reconciliationIntervalMs,
    alert: knomosis.alert,
    now: knomosis.now,
    uuid: knomosis.uuid,
    // Non-reversible actor ref for the WS-M.4.3c hash chain (domain-separated
    // so it never collides with any other accountRef use). The chain hashes
    // THIS, never the erasable actor_user_id, so erasure never breaks verify.
    opaqueRef: (id: string) => accountRef(knomosis.masterSecret, `governance-audit:${id}`),
  };
  return services;
}

let singleton: TreasuryServices | null = null;

export function setTreasuryServices(services: TreasuryServices): void {
  singleton = services;
}

/** Financial service: throws when unconfigured (never a silent fallback). */
export function getTreasuryServices(): TreasuryServices {
  if (singleton === null) {
    throw new Error('Treasury services not configured — call setTreasuryServices() at startup');
  }
  return singleton;
}

export function treasuryServicesConfigured(): boolean {
  return singleton !== null;
}

export function resetTreasuryServicesForTests(): void {
  singleton = null;
}
