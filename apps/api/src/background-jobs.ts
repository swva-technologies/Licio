// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Every background job, started in one place.  `LICIO_ROLE` decides which
// processes call this: in production the worker does and the API does not, so a
// long tick never delays a request.

import type { Logger } from 'pino';
import {
  AI_GOVERNANCE_SCHEDULER_INTERVAL_MS,
  startAiGovernanceScheduler,
} from './ai-governance/scheduler.js';
import type { AiGovernanceServices } from './ai-governance/services.js';
import {
  COMPLIANCE_SCHEDULER_INTERVAL_MS,
  startComplianceScheduler,
} from './compliance/scheduler.js';
import type { ComplianceServices } from './compliance/services.js';
import type { EventPipelineServices } from './events/services.js';
import { DEBATE_SCHEDULER_INTERVAL_MS, startDebateScheduler } from './forum/debate-scheduler.js';
import type { ForumServices } from './forum/services.js';
import type { AuthorHistoryReader } from './governance/forum-agent.js';
import {
  buildDeferredRemoderationApplier,
  buildModerationContextLoader,
} from './governance/forum-agent.js';
import {
  GOVERNANCE_SCHEDULER_INTERVAL_MS,
  startGovernanceScheduler,
} from './governance/scheduler.js';
import type { GovernanceService } from './governance/service.js';
import type { JobLeaseStore } from './identity/job-lease.js';
import { PRIVACY_SCHEDULER_INTERVAL_MS, startPrivacyScheduler } from './identity/privacy-jobs.js';
import type { IdentityServices } from './identity/services.js';
import { INGESTION_SCHEDULER_INTERVAL_MS, startIngestionScheduler } from './ingestion/scheduler.js';
import type { IngestionServices } from './ingestion/services.js';
import {
  INVARIANTS_SCHEDULER_INTERVAL_MS,
  startInvariantsScheduler,
} from './invariants/scheduler.js';
import type { InvariantPlatformServices } from './invariants/services.js';
import { KNOMOSIS_SCHEDULER_INTERVAL_MS, startKnomosisScheduler } from './knomosis/scheduler.js';
import type { KnomosisServices } from './knomosis/services.js';
import { LCAP_SCHEDULER_INTERVAL_MS, startLcapScheduler } from './lcap/scheduler.js';
import type { LcapIngestServer } from './lcap/server-ingest.js';
import type { StopJob } from './lib/leased-interval.js';
import { startReplyAlertScheduler } from './lib/reply-alerts.js';
import type { VapidConfig } from './lib/vapid.js';
import {
  MODERATION_SCHEDULER_INTERVAL_MS,
  startModerationScheduler,
} from './moderation/scheduler.js';
import type { ModerationServices } from './moderation/services.js';
import {
  RENDEZVOUS_SCHEDULER_INTERVAL_MS,
  startRendezvousScheduler,
} from './private-rendezvous/scheduler.js';
import type { RendezvousService } from './private-rendezvous/service.js';
import {
  EVENT_PIPELINE_SCHEDULER_INTERVAL_MS,
  startEventPipelineScheduler,
} from './pwatt/scheduler.js';
import { RANKING_SCHEDULER_INTERVAL_MS, startRankingScheduler } from './ranking/scheduler.js';
import type { RankingServices } from './ranking/services.js';
import { startTelemetryScheduler, TELEMETRY_SCHEDULER_INTERVAL_MS } from './telemetry/scheduler.js';
import type { TelemetryServices } from './telemetry/service.js';

export interface BackgroundJobDeps {
  readonly identity: IdentityServices;
  readonly events: EventPipelineServices;
  readonly ingestion: IngestionServices;
  readonly forum: ForumServices;
  readonly invariants: InvariantPlatformServices;
  readonly ranking: RankingServices;
  readonly moderation: ModerationServices;
  readonly aiGovernance: AiGovernanceServices;
  readonly governance: GovernanceService;
  readonly knomosis: KnomosisServices;
  readonly compliance: ComplianceServices;
  readonly telemetry: TelemetryServices;
  readonly lcap: LcapIngestServer;
  readonly rendezvous: RendezvousService;
  /** Null without a VAPID key pair: nothing can be sent. */
  readonly vapid: VapidConfig | null;
  readonly readAuthorHistory: AuthorHistoryReader;
  readonly lease: JobLeaseStore;
  readonly logger: Logger;
}

/** Starts them all.  The result stops them, and resolves when no run is left. */
export function startBackgroundJobs(deps: BackgroundJobDeps): StopJob {
  const {
    identity,
    events,
    ingestion,
    forum,
    invariants,
    ranking,
    moderation,
    aiGovernance,
    governance,
    knomosis,
    compliance,
    telemetry,
    lcap,
    rendezvous,
    vapid,
    readAuthorHistory,
    lease,
    logger,
  } = deps;
  const runner = { lease };
  const failed =
    (job: string) =>
    (err: unknown, task?: string): void =>
      logger.error({ err, task }, `${job} job failed`);

  return stopAll([
    // The 72 h export sweep and the 30-day deletion purge (WS-D.2.2c, WS-D.2.4a).
    // Expiry is also enforced at read time, so a missed tick never extends it.
    startPrivacyScheduler(identity, failed('privacy'), PRIVACY_SCHEDULER_INTERVAL_MS, runner),
    // WS-F: lifecycle and freshness sweeps, extraction retries, embedding backfill.
    startIngestionScheduler(
      ingestion,
      events,
      failed('ingestion'),
      INGESTION_SCHEDULER_INTERVAL_MS,
      runner,
    ),
    // WS-H batch tier: all twelve invariants, guarded and shadow-persisted, with
    // the nightly regression report at 00 UTC (WS-H.1.2d-2).
    startInvariantsScheduler(
      invariants,
      events,
      ingestion,
      failed('invariants'),
      INVARIANTS_SCHEDULER_INTERVAL_MS,
      runner,
    ),
    // WS-E: aggregation windows and PWAtt scoring (WS-E.2.1), retention and
    // anonymization sweeps (WS-E.1.4), real-time reconciliation (WS-E.3.2).
    startEventPipelineScheduler(
      events,
      identity,
      failed('event pipeline'),
      EVENT_PIPELINE_SCHEDULER_INTERVAL_MS,
      runner,
    ),
    // WS-I: feature refresh, the §22.4 decision-log sweep, the replay sample.
    startRankingScheduler(ranking, failed('ranking'), RANKING_SCHEDULER_INTERVAL_MS, runner),
    // WS-T: judge each arena past its edit window, finalize each one past its
    // steward-override window.
    startDebateScheduler(failed('debate'), DEBATE_SCHEDULER_INTERVAL_MS, runner),
    // WS-J: lift expired mutes and account actions, queue and SLA gauges.
    startModerationScheduler(
      moderation,
      failed('moderation'),
      MODERATION_SCHEDULER_INTERVAL_MS,
      runner,
    ),
    // WS-K: drift and report-rate alerts, accuracy from steward corrections.
    startAiGovernanceScheduler(
      aiGovernance,
      failed('ai-governance'),
      AI_GOVERNANCE_SCHEDULER_INTERVAL_MS,
      runner,
    ),
    // WS-U: the steward-election lifecycle and deferred re-moderation.
    startGovernanceScheduler(
      {
        service: governance,
        // The election quorum/turnout denominator is the SAME electorate that may vote
        // (active subscribers ∪ stewards, matching isRoomMember) — not just active
        // subscriptions — so a steward-role voter is counted.
        // The SETTLE fallback: a count AS OF the election's already-recorded open, which
        // is a different question from the freeze below and rightly a different read.
        eligibleVoterCount: (roomId, asOf) => forum.rooms.countEligibleVoters(roomId, asOf),
        // The FREEZE: the count and the instant it was measured at, together.
        measureElectorate: (roomId) => forum.rooms.measureEligibleVoters(roomId),
        // Re-validate an election winner is still a room member before seating them
        // (active subscription OR steward role — mirrors the ratification/vote gate).
        isRoomMember: async (roomId, userId) => {
          const subscription = await forum.rooms.getSubscription(roomId, userId);
          if (subscription?.status === 'active') return true;
          return (await forum.rooms.stewardRolesFor(roomId, userId)).length > 0;
        },
        // WS-U ADR-9 deferred re-moderation: reconstruct each outage-deferred
        // contribution's context from the live stores (the queue holds no content),
        // then raise an already-published contribution whose model judgment finally
        // decided a restriction, over the REAL forum + ingestion stores (floor-dominant;
        // routes to human review).
        loadModerationContext: buildModerationContextLoader({
          forum,
          readAuthorHistory,
        }),
        applyDeferredRemoderation: buildDeferredRemoderationApplier({
          forum,
          ingestion,
        }),
        log: (event, meta) => logger.info(meta, event),
        now: () => Date.now(),
      },
      failed('governance'),
      GOVERNANCE_SCHEDULER_INTERVAL_MS,
      runner,
    ),
    // WS-L: unlink finalization, gateway events, idempotent re-submission,
    // reconciliation; it also runs the WS-M treasury tick.
    startKnomosisScheduler(knomosis, failed('knomosis'), KNOMOSIS_SCHEDULER_INTERVAL_MS, runner),
    // WS-N: the counsel-scheduled retention sweep (legal holds skip and log).
    startComplianceScheduler(
      compliance,
      failed('compliance'),
      COMPLIANCE_SCHEDULER_INTERVAL_MS,
      runner,
    ),
    // WS-R: §24.1 checkpoints for each room whose log grew.  Without a
    // room-authority signing key there is nothing to issue.
    startLcapScheduler(lcap, failed('lcap'), LCAP_SCHEDULER_INTERVAL_MS, runner),
    // WS-S.6.6: expired presence rows and signals (§15.3.2).
    startRendezvousScheduler(
      rendezvous,
      failed('rendezvous'),
      RENDEZVOUS_SCHEDULER_INTERVAL_MS,
      runner,
    ),
    // WS-P.1.1d: rolling p75 aggregation, the regression alert, retention.
    startTelemetryScheduler(
      telemetry,
      failed('telemetry'),
      TELEMETRY_SCHEDULER_INTERVAL_MS,
      runner,
    ),
    // WS-T.6.2: the daily digests whose day has passed.
    ...(vapid === null
      ? []
      : [
          startReplyAlertScheduler(
            () => ({ forum, ingestion, events }),
            vapid,
            failed('reply alerts'),
            lease,
          ),
        ]),
  ]);
}

/** One stop for many: resolves when the last run in progress has finished. */
function stopAll(stops: readonly StopJob[]): StopJob {
  return async () => {
    await Promise.all(stops.map((stop) => stop()));
  };
}
