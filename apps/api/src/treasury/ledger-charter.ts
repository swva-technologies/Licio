// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A room's charter as the ledger holds it (GL.7): one hash over the charter's
// text and the law pack, the address its money goes to if the ledger stops, and
// the two voting rules, which come from the pack.  The members change it by a
// vote, so Licio follows the ledger's hash and never the other way round.

import { createHash } from 'node:crypto';
import { canonicalize, type LawPack, lawPackSchema, ledgerVoteRules } from '@licio/governance';
import { charterSectionsSchema } from '@licio/shared';
import type { LawPackRecord } from '../governance/stores.js';
import type { GatewayRoom } from '../knomosis/gateway-schemas.js';
import type { GovernanceProposalStore } from '../knomosis/stores.js';
import { type CharterDeps, charterContentHash, publishCharterVersion } from './charter.js';
import {
  activeLawPack,
  computeLawPackHash,
  type LawPackDeps,
  setActiveLawPack,
} from './law-packs.js';

export type LedgerCharter = GatewayRoom['charter'];

export interface LedgerCharterDeps extends LawPackDeps, CharterDeps {
  proposals: GovernanceProposalStore;
  /** How long a vote, its challenges and its enactment take. */
  wsmProposalConfig: () => {
    wsmDeliberationSeconds: number;
    wsmVotingSeconds: number;
    wsmChallengeWindowSeconds: number;
    wsmExecutionWindowSeconds: number;
  };
  alert: (event: string, meta: Record<string, unknown>) => void;
}

/** What the ledger's charter hash commits to. */
export function ledgerCharterHash(charterHash: string, lawPack: LawPackRecord): `0x${string}` {
  const parts = {
    charter: charterHash,
    law_pack: lawPack.hashCommitment ?? computeLawPackHash(lawPackSchema.parse(lawPack.lawPack)),
  };
  return `0x${createHash('sha256').update(canonicalize(parts), 'utf8').digest('hex')}`;
}

/** The voting rules a room with this pack has on the ledger. */
export function ledgerRulesOf(deps: Pick<LedgerCharterDeps, 'wsmProposalConfig'>, pack: LawPack) {
  const config = deps.wsmProposalConfig();
  return ledgerVoteRules(pack, {
    votingSeconds: config.wsmVotingSeconds,
    challengeSeconds: config.wsmChallengeWindowSeconds,
    executionSeconds: config.wsmExecutionWindowSeconds,
  });
}

/**
 * The room's charter on the ledger, with its text, its pack or both replaced.
 * Null while the room has not adopted both.
 */
export async function ledgerCharterOf(
  deps: LedgerCharterDeps,
  roomId: string,
  exitAddress: string,
  change: { contentHash?: string; lawPack?: { record: LawPackRecord; pack: LawPack } } = {},
): Promise<LedgerCharter | null> {
  const lawPack = change.lawPack ?? (await activeLawPack(deps, roomId));
  const contentHash = change.contentHash ?? (await currentCharterHash(deps, roomId));
  if (lawPack === null || contentHash === null) return null;
  return {
    charterHash: ledgerCharterHash(contentHash, lawPack.record),
    exitAddress: exitAddress.toLowerCase(),
    ...ledgerRulesOf(deps, lawPack.pack),
  };
}

async function currentCharterHash(deps: CharterDeps, roomId: string): Promise<string | null> {
  const profile = await deps.profiles.get(roomId);
  const versions = await deps.charters.listByRoom(roomId);
  const current = versions.find((v) => v.charterVersionId === profile?.charterVersionId);
  return current?.contentHash ?? null;
}

/**
 * Bring the room to the charter the ledger says is in force: find the text and
 * the pack its hash commits to among the room's versions, its packs and its
 * charter proposals.  A hash Licio has no text for is reported, not guessed.
 */
export async function adoptLedgerCharter(
  deps: LedgerCharterDeps,
  roomId: string,
  charterHash: string,
): Promise<void> {
  const packs = (await deps.lawPacks.listByRoom(roomId)).filter((p) => p.published === true);
  const versions = await deps.charters.listByRoom(roomId);
  const drafts = (await deps.proposals.listByRoom(roomId, 10_000)).flatMap((proposal) => {
    const sections = charterSectionsSchema.safeParse(proposal.requestedAction['sections']);
    return sections.success ? [sections.data] : [];
  });
  const texts = [
    ...versions.map(({ contentHash, charterVersionId }) => ({ contentHash, charterVersionId })),
    ...drafts.map((sections) => ({ contentHash: charterContentHash(sections), sections })),
  ];
  for (const text of texts) {
    const lawPack = packs.find((p) => ledgerCharterHash(text.contentHash, p) === charterHash);
    if (lawPack === undefined) continue;
    const profile = await deps.profiles.get(roomId);
    if ('sections' in text) {
      await publishCharterVersion(deps, { roomId, sections: text.sections, actorUserId: null });
    } else if (profile?.charterVersionId !== text.charterVersionId) {
      const now = new Date(deps.now()).toISOString();
      await deps.profiles.setCharterPointer(roomId, text.charterVersionId, now);
    }
    if (profile?.lawPackId !== lawPack.lawPackId) {
      await setActiveLawPack(deps, { roomId, record: lawPack, actorUserId: null });
    }
    return;
  }
  deps.alert('wsm.ledger_charter.unknown', { room_id: roomId, charter_hash: charterHash });
}
