// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The cases that jurors practise on (docs/planning/25-deals-and-juries.md, section
// 7).  Disputes that are over are the ones that measure a juror: there is nothing
// left to gain from a bribe in them, and nobody knows their answer until fifteen
// have given one.  The written ones below are for the start, and for whoever wants
// to join.  Their answers are public, like all of Licio's code, so they teach and
// a right answer to one earns nothing.

import { createHash } from 'node:crypto';
import { KNOMOSIS_ASSET_DECIMALS, type LedgerSide } from '@licio/shared';
import { DAY_MS } from '../events/privacy-gate.js';
import type { RoomGovernancePort } from '../knomosis/preflight.js';
import type { GovernanceProposalRecord, GovernanceProposalStore } from '../knomosis/stores.js';
import type { JurorOpinionRecord, JuryDutyStore, PracticeCaseRecord } from './jury-duty-stores.js';
import { checksOf } from './ledger-effect.js';
import type { DealFileStore } from './stores.js';

/** The words of a case, without its amounts. */
export interface CaseText {
  title: string;
  agreed: string;
  payerSays: string;
  payeeSays: string;
}

export interface PracticeCaseDeps {
  duty: JuryDutyStore;
  proposals: GovernanceProposalStore;
  dealFiles: DealFileStore;
  rooms: RoomGovernancePort;
  /** Shorten a text in other words, or null when no machine is there to do it. */
  shortenCaseFile: (input: {
    ref: string;
    roomId: string;
    title: string;
    body: string;
  }) => Promise<string | null>;
  now: () => number;
  uuid: () => string;
}

/** A dispute is practice from a month after it was closed, for three more. */
const FROM_MS = 30 * DAY_MS;
const UNTIL_MS = 120 * DAY_MS;

/** Nobody has this account, so it can read only what everybody can. */
const NOBODY = '00000000-0000-0000-0000-000000000000';

// ---------------------------------------------------------------------------
// Taking out who and what a dispute was about
// ---------------------------------------------------------------------------

const IDENTIFIERS: readonly (readonly [RegExp, string])[] = [
  [/https?:\/\/\S+|www\.\S+/giu, 'a link'],
  [/[^\s@]+@[^\s@]+/gu, 'an address'],
  [/@[\p{L}\p{N}_.-]+/gu, 'a member'],
  [/0x[0-9a-f]+/giu, 'an account'],
  [/[$€£]\s?\p{N}[\p{N}.,]*/gu, 'an amount'],
  [/\p{N}[\p{N}.,]*\s?(?:[€£$]|(?:USDC?|EUR|ETH|dollars?|euros?)\b)/giu, 'an amount'],
  // Dates, times, versions, years and large numbers.  A plain count stays: often
  // the dispute is about it.
  [/\p{N}+(?:[.,:/-]\p{N}+)+/gu, 'a number'],
  [/\p{N}{4,}/gu, 'a number'],
];
/** A word with a capital that does not begin a sentence. */
const NAME = /(?<=[^\s.!?:;"'“([-]["')”]?[ \t])\p{Lu}[\p{L}'’-]+/gu;
/** Any word with a capital, and what follows a verb or a thing more often than a name. */
const CAPITAL =
  /(?<![\p{L}'’-])(\p{Lu}[\p{L}'’-]*)(\s+(?:a|an|the|this|that|these|those|my|our|your|his|her|its|their|of|all|any|each|every)\b)?/gu;
/** Words that begin a sentence and are nobody's name. */
const PLAIN = new Set(
  `a about after again all almost already also although always an and another any anybody anyone
  anything are around as asked at because before being besides both but by can cannot could did
  do does doing done due during each either enough even every everybody everyone everything except
  few finally first five for forty four from further had half has have having he hence her here
  hers his how however i if in indeed instead is it its just last later least less made many maybe
  members more moreover most mostly much my neither never next no nobody none nor not nothing now
  of often on once one only or other others otherwise our out over paid part pay payment perhaps
  please quite rather seven several she should shops since six so some somebody someone something
  sometimes soon still such ten than that the their them then there therefore these they third
  this those though three thus till to together too twelve twenty two under unless unlike until up
  upon us usually very was we were what whatever when whenever where whereas whether which while
  who whoever whole whose why with within without work would yes yet you your`.split(/\s+/u),
);

/** The words that begin a sentence and could be somebody's name: not plain ones, and
 *  none that is written without a capital somewhere else. */
function doubtfulWords(parts: readonly string[]): string[] {
  const words = parts.join('\n').match(/[\p{L}'’-]+/gu) ?? [];
  const lower = new Set(words.filter((word) => /^\p{Ll}/u.test(word)));
  return parts.flatMap((part) =>
    [...part.matchAll(CAPITAL)].flatMap(([, word = '', follows]) => {
      const small = word.toLowerCase();
      const stem = small.split(/['’-]/u)[0] ?? '';
      return follows !== undefined || PLAIN.has(stem) || lower.has(small) ? [] : [small];
    }),
  );
}

/** Replace names, numbers, links and addresses, and say which words those were.  A
 *  word that begins a sentence and may be a name stays, and is one of the secrets:
 *  a case that still has it cannot be shown. */
export function maskCase(text: CaseText): { masked: CaseText; secrets: Set<string> } {
  const secrets = new Set<string>();
  const parts = Object.entries(text).map(([key, value]: [string, string]) => {
    let part = value;
    for (const [pattern, word] of IDENTIFIERS) {
      part = part.replace(pattern, (found) => {
        secrets.add(found.toLowerCase());
        return word;
      });
    }
    for (const [name] of part.matchAll(NAME)) secrets.add(name.toLowerCase());
    return [key, part] as const;
  });
  // A name that is found once is a name everywhere, also where a sentence begins.
  const names = new Set(secrets);
  for (const word of doubtfulWords(parts.map(([, part]) => part))) secrets.add(word);
  const masked = parts.map(([key, part]) => [
    key,
    part.replace(/[\p{L}'’-]+/gu, (word) =>
      /^\p{Lu}/u.test(word) && names.has(word.toLowerCase()) ? 'someone' : word,
    ),
  ]);
  return { masked: Object.fromEntries(masked) as CaseText, secrets };
}

/** Whether a rewritten case says something that was taken out. */
export function tellsSecret(text: CaseText, secrets: ReadonlySet<string>): boolean {
  const words = Object.values(text).join('\n');
  for (const [pattern] of IDENTIFIERS) if (new RegExp(pattern).test(words)) return true;
  return (words.match(/[\p{L}'’-]+/gu) ?? []).some(
    (word) => /^\p{Lu}/u.test(word) && secrets.has(word.toLowerCase()),
  );
}

/** Factors in percent that change the amounts of a case, all by the same one. */
const SCALES = [50, 60, 75, 125, 150, 175, 200] as const;

export function scaleAmounts<K extends string>(
  amounts: Record<K, string>,
  asset: string,
  seed: string,
): Record<K, string> {
  const byte = createHash('sha256').update(seed).digest()[0] ?? 0;
  const percent = BigInt(SCALES[byte % SCALES.length] ?? 100);
  const unit = 10n ** BigInt(KNOMOSIS_ASSET_DECIMALS[asset] ?? 0);
  const scaled = Object.entries<string>(amounts).map(([key, amount]) => {
    const value = (BigInt(amount) * percent) / 100n;
    // Whole units, unless too little is left of it to tell the offers apart.
    return [key, `${value < 20n * unit ? value : (value / unit) * unit}`];
  });
  return Object.fromEntries(scaled);
}

/** What the real jurors picked in the end, by the votes that Licio saw. */
export function ruledBy(opinions: readonly JurorOpinionRecord[]): LedgerSide | null {
  for (const onAppeal of [true, false]) {
    const votes = opinions.filter((one) => one.cast && one.onAppeal === onAppeal);
    for (const side of ['payer', 'payee'] as const) {
      if (votes.filter((one) => one.choice === side).length >= (onAppeal ? 8 : 2)) return side;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

/** Add the written cases, and make a case of at most one dispute that is over. */
export async function syncPracticeCases(deps: PracticeCaseDeps): Promise<PracticeCaseRecord[]> {
  const cases = await deps.duty.listCases();
  const known = new Set(cases.map((one) => one.caseId));
  let added = false;
  for (const one of WRITTEN_CASES) {
    if (!known.has(one.caseId)) added = (await deps.duty.addCase(one)) || added;
  }
  const at = (ago: number) => new Date(deps.now() - ago).toISOString();
  const used = new Set(cases.map((one) => one.proposalId));
  const closed = (await deps.proposals.listClosedDeals(at(UNTIL_MS), at(FROM_MS))).filter(
    (one) => !used.has(one.proposalId),
  );
  // Another one each time, so that one that fails does not hold up the others.
  const next = closed[Math.floor(deps.now() / 1000) % closed.length];
  if (next !== undefined) added = (await deps.duty.addCase(await caseOf(deps, next))) || added;
  return added ? deps.duty.listCases() : cases;
}

/** The practice case of a grant that was closed; one that cannot be used has no text. */
async function caseOf(
  deps: PracticeCaseDeps,
  proposal: GovernanceProposalRecord,
): Promise<PracticeCaseRecord> {
  const { proposalId, roomId, asset, requestedAmount } = proposal;
  const caseId = deps.uuid();
  const record: PracticeCaseRecord = {
    caseId,
    proposalId,
    title: '',
    agreed: '',
    payerSays: '',
    payeeSays: '',
    asset: asset ?? '',
    amount: '0',
    payerOffer: '0',
    payeeOffer: '0',
    ruled: null,
    answer: null,
    withheld: true,
    createdAt: new Date(deps.now()).toISOString(),
    settledAt: null,
  };
  const files = await deps.dealFiles.list(proposalId);
  const payer = files.find((one) => one.side === 'payer');
  const payee = files.find((one) => one.side === 'payee');
  // Without a jury there was no dispute.  What a private room said stays there, and
  // so does what somebody had erased.
  if (payer?.offer == null || payee?.offer == null || payer.body === '' || payee.body === '') {
    return record;
  }
  if (requestedAmount === null || !(await deps.rooms.contentVisibleToUser(roomId, NOBODY))) {
    return record;
  }
  const { masked, secrets } = maskCase({
    title: proposal.title,
    agreed: [
      proposal.plainLanguageSummary,
      proposal.expectedDeliverable,
      ...checksOf(proposal),
    ].join('\n'),
    payerSays: [payer.body, payer.reply ?? ''].join('\n').trim(),
    payeeSays: [payee.body, payee.reply ?? ''].join('\n').trim(),
  });
  // Nobody rewrites a title, and the agreement says what the work was.
  if (tellsSecret({ title: masked.title, agreed: '', payerSays: '', payeeSays: '' }, secrets)) {
    masked.title = 'Work for a room';
  }
  // Said in other words, nobody can look it up.  The machine gets no names either.
  const text = { ...masked };
  for (const part of ['agreed', 'payerSays', 'payeeSays'] as const) {
    const ref = `${caseId}/${part}`;
    const { title, [part]: body } = masked;
    text[part] = (await deps.shortenCaseFile({ ref, roomId, title, body })) ?? body;
  }
  if (tellsSecret(text, secrets)) return record;
  const { offer: payerOffer } = payer;
  const { offer: payeeOffer } = payee;
  return {
    ...record,
    ...text,
    ...scaleAmounts({ amount: requestedAmount, payerOffer, payeeOffer }, record.asset, caseId),
    ruled: ruledBy(await deps.duty.opinionsOn(proposalId)),
    withheld: false,
  };
}

// ---------------------------------------------------------------------------
// Written cases
// ---------------------------------------------------------------------------

const usd = (amount: number): string => `${amount}000000`;

function written(
  n: number,
  title: string,
  agreed: string,
  payerSays: string,
  payeeSays: string,
  [amount, payerOffer, payeeOffer]: readonly [number, number, number],
  answer: LedgerSide,
): PracticeCaseRecord {
  const at = '2026-12-28T00:00:00.000Z';
  return {
    caseId: `7a1c0000-0000-4000-8000-0000000000${`${n}`.padStart(2, '0')}`,
    proposalId: null,
    title,
    agreed,
    payerSays,
    payeeSays,
    asset: 'USDC',
    amount: usd(amount),
    payerOffer: usd(payerOffer),
    payeeOffer: usd(payeeOffer),
    ruled: null,
    answer,
    withheld: false,
    createdAt: at,
    settledAt: at,
  };
}

/** Each has one offer that is plainly closer to what was agreed. */
export const WRITTEN_CASES: readonly PracticeCaseRecord[] = [
  written(
    1,
    'Ten interviews with market traders',
    'Ten recorded interviews with traders, each at least twenty minutes, with a written transcript.',
    'We got six interviews. The other four were never sent. We pay for six of ten.',
    'Six went well, and four traders cancelled on me. I spent weeks on it and want nearly all of it.',
    [500, 300, 480],
    'payer',
  ),
  written(
    2,
    'A map of the public water taps',
    'A map of every public tap in the town, with photos, as a file anyone can open.',
    'The map is fine, but it is not as pretty as we hoped. We want half of the money back.',
    'All taps are on it, each with a photo, and the file opens everywhere. Nothing was said about looks.',
    [400, 200, 400],
    'payee',
  ),
  written(
    3,
    'Translate the safety guide',
    'The whole safety guide in Portuguese, checked by a second reader.',
    'All of it was translated, but no second reader checked it, and we found two wrong doses. We paid somebody else for the check.',
    'Every page is translated. A check is a detail, so I ask for the whole sum.',
    [600, 450, 600],
    'payer',
  ),
  written(
    4,
    'Repair the data page',
    'The page loads again and shows the numbers of the last three years.',
    'It took two weeks longer than we liked, so we offer a third.',
    'It works and has all three years. No date was missed: the one we agreed on is next week.',
    [300, 100, 300],
    'payee',
  ),
  written(
    5,
    'Report on bus delays',
    'A report from own measurements at five stops over four weeks, with the raw data.',
    'The text is there, but it only repeats an old report of the city. There are no measurements and no data. We offer a small sum for the writing.',
    'I read a lot and wrote thirty pages. The city has measured it already, so I did not need to.',
    [900, 150, 800],
    'payer',
  ),
  written(
    6,
    'Film of the harvest festival',
    'A film of about fifteen minutes, with captions, that the room can use freely.',
    'It is eighteen minutes long, not fifteen, so it is not what we ordered. We offer half.',
    'About fifteen was the plan and it runs a little longer. It has captions and you may use it freely.',
    [700, 350, 700],
    'payee',
  ),
  written(
    7,
    'Workshop on reading statistics',
    'Two evenings for up to thirty people, with the slides afterwards.',
    'Only the first evening took place. The second was cancelled by the teacher on the day. We pay for one evening and the slides.',
    'I was ready for both and lost a day on the second one. The slides are the main thing anyway.',
    [400, 230, 380],
    'payer',
  ),
  written(
    8,
    'Archive of the old newsletters',
    'All newsletters of the first ten years scanned and searchable.',
    'Nobody has used the archive yet, so it is not worth what we agreed to. We offer a quarter.',
    'Every issue of the ten years is there and can be searched. How many people use it was never part of it.',
    [800, 200, 800],
    'payee',
  ),
  written(
    9,
    'Test of air sensors',
    'Three kinds of sensor compared side by side for six weeks, and the results published.',
    'One of the three sensors broke in the first week and was not replaced. The report says so. We pay for two thirds.',
    'It broke, which is not my fault. The report is out, so the whole sum is due.',
    [900, 600, 900],
    'payer',
  ),
  written(
    10,
    'Checklist for new members',
    'A checklist of one page, made with the comments of at least five members.',
    'A member who joined later does not like it. We want to pay half.',
    'It is one page, and eight members commented on the draft. Their names and comments are in my file.',
    [150, 75, 150],
    'payee',
  ),
  written(
    11,
    'Bring the forum rules up to date',
    'A new text of the rules, a list of what changed, and one meeting to explain it.',
    'We got the text and the meeting. The list of changes is missing, which is about a tenth of the work. We keep a tenth back.',
    'Anybody can compare the two texts. I want everything.',
    [500, 450, 500],
    'payer',
  ),
  written(
    12,
    'Photos of the riverbank',
    'Forty photos of the riverbank, taken in the same places as those of ten years ago.',
    'We wanted sunny photos. Most show clouds. We pay a third.',
    'All forty are from the same places, with a list to prove it. The weather was not mentioned anywhere.',
    [450, 150, 450],
    'payee',
  ),
  written(
    13,
    'Survey of local shops',
    'Answers of at least one hundred shops to ten questions, as a table.',
    'The table has forty rows. Fifteen of them are the same shops twice. We offer a quarter.',
    'Shops do not like to answer. I asked more than two hundred, and that is what counts.',
    [1000, 250, 850],
    'payer',
  ),
  written(
    14,
    'Tool that finds broken links',
    'A small tool that lists the broken links of our pages, with instructions.',
    'It found more broken links than we thought, and now we have a lot of work. We offer half.',
    'It does what it should: it lists them, and the instructions are two pages. More links were broken than you knew.',
    [600, 300, 600],
    'payee',
  ),
];
