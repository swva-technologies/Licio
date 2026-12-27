// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The page of one held grant, and the page of a juror.

import { useNavigate, useParams } from '@tanstack/react-router';
import { DealPanel } from '../../components/deals/DealPanel.js';
import { JurorPanel } from '../../components/deals/JurorPanel.js';
import { useT } from '../../i18n/index.js';
import { useDealQuery, useJurorQuery } from '../../lib/queries.js';
import { PageScaffold } from './PageScaffold.js';
import { usePageFocus } from './usePageFocus.js';

export function DealPage(): React.ReactElement {
  const t = useT();
  const navigate = useNavigate();
  const { proposalId } = useParams({ from: '/deals/$proposalId' });
  const query = useDealQuery(proposalId);
  const title = query.data?.title ?? t('deal.title', 'Held grant');
  usePageFocus(title);
  const roomId = query.data?.room_id;
  return (
    <PageScaffold
      title={title}
      titlePlacement="body"
      onBack={() =>
        void (roomId === undefined
          ? navigate({ to: '/profile/jury' })
          : navigate({ to: '/rooms/$roomId/governance', params: { roomId } }))
      }
      query={query}
    >
      {(deal) => <DealPanel deal={deal} />}
    </PageScaffold>
  );
}

export function JurorPage(): React.ReactElement {
  const t = useT();
  const navigate = useNavigate();
  const title = t('profile.jury', 'Juries and held grants');
  usePageFocus(title);
  return (
    <PageScaffold
      title={title}
      onBack={() => void navigate({ to: '/profile' })}
      query={useJurorQuery()}
    >
      {(juror) => <JurorPanel juror={juror} />}
    </PageScaffold>
  );
}
