// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The compliance query hook. It is apart from `queries.ts` because every page loads
// that module, and this one brings all of the compliance schemas with it, which only
// the wallet pages use.
import { useQuery } from '@tanstack/react-query';
import { fetchFeatureAvailability } from './compliance-api.js';
import { cachePolicy } from './query-client.js';
import { queryKeys } from './query-keys.js';

/**
 * The §17.10 per-feature availability (region + the concrete disable REASON per
 * crypto/governance feature). Always-fresh (a jurisdiction change or kill switch
 * must surface promptly), so it powers the wallet page's DisabledFeatureExplanation
 * with the real reason a feature is off rather than a generic notice.
 */
export function useFeatureAvailabilityQuery() {
  return useQuery({
    queryKey: queryKeys.featureAvailability(),
    queryFn: () => fetchFeatureAvailability(),
    ...cachePolicy.featureFlags,
  });
}
