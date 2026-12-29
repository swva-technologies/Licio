// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Held grants and juries: the typed client of `apps/api/src/routes/deals.ts`.

import {
  type DealStepDraftRequest,
  type DealView,
  dealViewResponseSchema,
  type JurorDecisionRequest,
  type JurorStatus,
  type JuryOversight,
  jurorStatusResponseSchema,
  juryOversightSchema,
  type LedgerSide,
  roomActionDraftResponseSchema,
  type VoterRegisterRequest,
} from '@licio/shared';
import { client, parseResponse } from './api.js';

export async function fetchDeal(proposalId: string): Promise<DealView> {
  const res = await client.v1.deals[':proposalId'].$get({ param: { proposalId } });
  return (await parseResponse(res, dealViewResponseSchema)).deal;
}

/** Write what the reader's side tells the jurors. */
export async function saveDealFile(proposalId: string, body: string): Promise<DealView> {
  const res = await client.v1.deals[':proposalId'].file.$put({
    param: { proposalId },
    json: { body },
  });
  return (await parseResponse(res, dealViewResponseSchema)).deal;
}

/** Answer the other side's file, once. */
export async function saveDealReply(proposalId: string, reply: string): Promise<DealView> {
  const res = await client.v1.deals[':proposalId'].reply.$put({
    param: { proposalId },
    json: { reply },
  });
  return (await parseResponse(res, dealViewResponseSchema)).deal;
}

/** The message the server wrote for one step of a held grant. */
export async function draftDealStep(
  proposalId: string,
  input: DealStepDraftRequest,
): Promise<Record<string, string>> {
  const res = await client.v1.deals[':proposalId'].draft.$post({
    param: { proposalId },
    json: input,
  });
  return (await parseResponse(res, roomActionDraftResponseSchema)).message;
}

export async function fetchJurorStatus(): Promise<JurorStatus> {
  return (await parseResponse(await client.v1.juror.$get(), jurorStatusResponseSchema)).juror;
}

export async function registerJuror(input: VoterRegisterRequest): Promise<JurorStatus> {
  const res = await client.v1.juror.$post({ json: input });
  return (await parseResponse(res, jurorStatusResponseSchema)).juror;
}

export async function withdrawJuror(): Promise<JurorStatus> {
  return (await parseResponse(await client.v1.juror.$delete(), jurorStatusResponseSchema)).juror;
}

/** What somebody does about the practice cases: ask for the ones before joining,
 *  answer one, or ask for a person to look at why their place ended. */
export type JurorServiceStep =
  | { kind: 'entry' }
  | { kind: 'answer'; caseId: string; choice: LedgerSide }
  | { kind: 'review'; statement: string };

export async function sendJurorServiceStep(step: JurorServiceStep): Promise<JurorStatus> {
  const juror = client.v1.juror;
  const send = () => {
    switch (step.kind) {
      case 'entry':
        return juror.entry.$post();
      case 'answer':
        return juror.answers.$post({ json: { case_id: step.caseId, choice: step.choice } });
      case 'review':
        return juror.review.$post({ json: { statement: step.statement } });
    }
  };
  return (await parseResponse(await send(), jurorStatusResponseSchema)).juror;
}

export async function fetchJuryOversight(): Promise<JuryOversight> {
  return parseResponse(await client.v1.juries.oversight.$get(), juryOversightSchema);
}

export async function decideJuror(input: JurorDecisionRequest): Promise<JuryOversight> {
  return parseResponse(
    await client.v1.juries.decisions.$post({ json: input }),
    juryOversightSchema,
  );
}
