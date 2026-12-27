// SPDX-License-Identifier: AGPL-3.0-or-later
import { createFileRoute } from '@tanstack/react-router';
import { requireAuth } from '../routing/route-guard.js';
import { DealPage } from './-pages/deals.js';

export const Route = createFileRoute('/deals/$proposalId')({
  beforeLoad: requireAuth,
  component: DealPage,
});
