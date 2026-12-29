// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Held grants and juries (docs/planning/25-deals-and-juries.md):
//   GET    /deals/:proposalId          a held grant, its offers, files and ruling
//   PUT    /deals/:proposalId/file     what the reader's side tells the jurors
//   POST   /deals/:proposalId/draft    the message a side, a juror or anybody signs
//   GET    /juror                      the reader's place, cases and own grants
//   POST   /juror, DELETE /juror       become a juror, and leave
//   PUT    /deals/:proposalId/reply    a side's one answer to the other's file
//   POST   /juror/entry, /answers      practice cases, before joining and after
//   POST   /juror/review               ask for a person to look at a place that ended
//   GET    /juries/oversight           what waits for Licio's own staff
//   POST   /juries/decisions           what they decide about a juror
//
// The sides of a deal and its jurors need not be members of the room, so nothing
// here asks for that; the ledger's accounts say who may do what.

import {
  dealFileRequestSchema,
  dealReplyRequestSchema,
  dealStepDraftRequestSchema,
  dealViewResponseSchema,
  jurorDecisionRequestSchema,
  jurorReviewRequestSchema,
  jurorStatusResponseSchema,
  juryOversightSchema,
  practiceAnswerRequestSchema,
  roomActionDraftResponseSchema,
  uuidSchema,
  voterRegisterRequestSchema,
} from '@licio/shared';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { requireGovernanceEligibility } from '../governance/eligibility.js';
import { getKnomosisServices } from '../knomosis/services.js';
import { zValidator } from '../lib/validate.js';
import {
  type AuthEnv,
  authMiddleware,
  requireAuth,
  requireSteward,
  requireVerifiedAccount,
} from '../middleware/auth.js';
import { dealsOf, dealView, saveDealFile, saveDealReply } from '../treasury/deals.js';
import { jurorStatus, juryDeployment, registerJuror, withdrawJuror } from '../treasury/jurors.js';
import {
  answerPractice,
  decideJuror,
  juryOversight,
  requestReview,
  startEntry,
} from '../treasury/jury-duty.js';
import { draftRoomAction } from '../treasury/room-ledger.js';
import { getTreasuryServices } from '../treasury/services.js';
import { deny, flagGate, tgError } from './treasury-responses.js';

const dealParam = zValidator('param', z.object({ proposalId: uuidSchema }));

const viewOf = (proposalId: string, userId: string) =>
  dealView(getTreasuryServices(), proposalId, userId, async (roomId) => {
    const { rooms } = getKnomosisServices();
    return rooms !== null && (await rooms.contentVisibleToUser(roomId, userId));
  });

async function sendStatus(c: Context<AuthEnv>, userId: string) {
  const services = getTreasuryServices();
  const read = await jurorStatus(services, userId);
  if ('code' in read) return tgError(c, read);
  const sides = (await dealsOf(services, userId)).map(({ proposal, side }) => ({
    proposal_id: proposal.proposalId,
    title: proposal.title,
    side,
  }));
  return c.json(jurorStatusResponseSchema.parse({ juror: { ...read.status, sides } }));
}

export function createDealRoutes() {
  return (
    new Hono<AuthEnv>()
      .get('/deals/:proposalId', authMiddleware(), dealParam, async (c) => {
        const gate = flagGate('governance');
        if (gate) return c.json(deny(gate.code, gate.message), 503);
        const view = await viewOf(c.req.valid('param').proposalId, requireAuth(c).userId);
        if ('code' in view) return tgError(c, view);
        return c.json(dealViewResponseSchema.parse({ deal: view.deal }));
      })
      .put(
        '/deals/:proposalId/file',
        authMiddleware(),
        requireVerifiedAccount(),
        dealParam,
        zValidator('json', dealFileRequestSchema),
        async (c) => {
          const gate = flagGate('crypto');
          if (gate) return c.json(deny(gate.code, gate.message), 503);
          const { userId } = requireAuth(c);
          const { proposalId } = c.req.valid('param');
          const { body } = c.req.valid('json');
          const saved = await saveDealFile(getTreasuryServices(), { proposalId, userId, body });
          if ('code' in saved) return tgError(c, saved);
          const view = await viewOf(proposalId, userId);
          if ('code' in view) return tgError(c, view);
          return c.json(dealViewResponseSchema.parse({ deal: view.deal }));
        },
      )
      .put(
        '/deals/:proposalId/reply',
        authMiddleware(),
        requireVerifiedAccount(),
        dealParam,
        zValidator('json', dealReplyRequestSchema),
        async (c) => {
          const gate = flagGate('governance');
          if (gate) return c.json(deny(gate.code, gate.message), 503);
          const { proposalId } = c.req.valid('param');
          const { userId } = requireAuth(c);
          const { reply } = c.req.valid('json');
          const saved = await saveDealReply(getTreasuryServices(), { proposalId, userId, reply });
          if ('code' in saved) return tgError(c, saved);
          const view = await viewOf(proposalId, userId);
          if ('code' in view) return tgError(c, view);
          return c.json(dealViewResponseSchema.parse({ deal: view.deal }));
        },
      )
      .post(
        '/deals/:proposalId/draft',
        authMiddleware(),
        requireVerifiedAccount(),
        dealParam,
        zValidator('json', dealStepDraftRequestSchema),
        async (c) => {
          const gate = flagGate('crypto');
          if (gate) return c.json(deny(gate.code, gate.message), 503);
          const services = getTreasuryServices();
          const { proposalId } = c.req.valid('param');
          const { userId } = requireAuth(c);
          const view = await viewOf(proposalId, userId);
          if ('code' in view) return tgError(c, view);
          const body = c.req.valid('json');
          const draft = await draftRoomAction(services, {
            roomId: view.deal.room_id,
            userId,
            actionType: body.action_type,
            deploymentId: view.deal.deployment_id,
            actor: body.actor,
            proposalId,
            choice: body.choice,
            payeeShare: body.payee_share,
            exitAddress: null,
          });
          if (!draft.ok) return c.json(deny(draft.code, draft.message), 409);
          if (body.reasons !== null && body.choice !== null) {
            await services.duty.saveOpinion({
              proposalId,
              onAppeal: draft.message['onAppeal'] === 'true',
              userId,
              choice: body.choice,
              reasons: body.reasons,
              updatedAt: new Date(services.now()).toISOString(),
            });
          }
          return c.json(roomActionDraftResponseSchema.parse({ message: draft.message }));
        },
      )
      .get('/juror', authMiddleware(), async (c) => {
        const gate = flagGate('governance');
        if (gate) return c.json(deny(gate.code, gate.message), 503);
        return sendStatus(c, requireAuth(c).userId);
      })
      .post(
        '/juror',
        authMiddleware(),
        requireVerifiedAccount(),
        // One person has one place, so a juror's identity is checked.
        requireGovernanceEligibility(),
        zValidator('json', voterRegisterRequestSchema),
        async (c) => {
          const gate = flagGate('crypto');
          if (gate) return c.json(deny(gate.code, gate.message), 503);
          const { userId } = requireAuth(c);
          const { wallet_account_id: walletAccountId, actor } = c.req.valid('json');
          const services = getTreasuryServices();
          const result = await registerJuror(services, { userId, walletAccountId, actor });
          if ('code' in result) return tgError(c, result);
          return sendStatus(c, userId);
        },
      )
      // Leaving is always open: no flag is asked for it.
      .delete('/juror', authMiddleware(), async (c) => {
        const { userId } = requireAuth(c);
        await withdrawJuror(getTreasuryServices(), userId);
        return sendStatus(c, userId);
      })
      // The three practice cases before joining.
      .post('/juror/entry', authMiddleware(), requireGovernanceEligibility(), async (c) => {
        const gate = flagGate('governance');
        if (gate) return c.json(deny(gate.code, gate.message), 503);
        const { userId } = requireAuth(c);
        const started = await startEntry(getTreasuryServices(), userId);
        if ('code' in started) return tgError(c, started);
        return sendStatus(c, userId);
      })
      .post(
        '/juror/answers',
        authMiddleware(),
        requireGovernanceEligibility(),
        zValidator('json', practiceAnswerRequestSchema),
        async (c) => {
          const gate = flagGate('governance');
          if (gate) return c.json(deny(gate.code, gate.message), 503);
          const { userId } = requireAuth(c);
          const { case_id: caseId, choice } = c.req.valid('json');
          const taken = await answerPractice(getTreasuryServices(), { userId, caseId, choice });
          if ('code' in taken) return tgError(c, taken);
          return sendStatus(c, userId);
        },
      )
      // Asking for a person to look at a decision is open to everybody it is about.
      .post(
        '/juror/review',
        authMiddleware(),
        zValidator('json', jurorReviewRequestSchema),
        async (c) => {
          const { userId } = requireAuth(c);
          const { statement } = c.req.valid('json');
          const asked = await requestReview(getTreasuryServices(), { userId, statement });
          if ('code' in asked) return tgError(c, asked);
          return sendStatus(c, userId);
        },
      )
      .get('/juries/oversight', authMiddleware(), requireSteward(), async (c) => {
        const deployment = juryDeployment()?.deployment_id ?? null;
        const report = await juryOversight(getTreasuryServices(), deployment);
        return c.json(juryOversightSchema.parse(report));
      })
      .post(
        '/juries/decisions',
        authMiddleware(),
        requireSteward(),
        zValidator('json', jurorDecisionRequestSchema),
        async (c) => {
          const { user_id: userId, decision, note } = c.req.valid('json');
          const byUserId = requireAuth(c).userId;
          const services = getTreasuryServices();
          const decided = await decideJuror(services, { userId, decision, note, byUserId });
          if ('code' in decided) return tgError(c, decided);
          const deployment = juryDeployment()?.deployment_id ?? null;
          return c.json(juryOversightSchema.parse(await juryOversight(services, deployment)));
        },
      )
  );
}
