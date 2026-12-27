// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The feed card's form of a content warning (SPEC §19.4).  It names the warning in the
// place of the story's image or video, which is not requested.
import type { ContentWarning } from '@licio/shared';
import { useT } from '../../../i18n/index.js';
import { Icon } from '../../ui/Icon/index.js';
import { warningLabel } from './warning-labels.js';

export function ContentWarningNotice({
  warnings,
  hidesMedia,
}: {
  warnings: readonly ContentWarning[];
  hidesMedia: boolean;
}): React.ReactElement {
  const t = useT();
  return (
    <div className="flex flex-col gap-1 rounded-md bg-warning-soft p-3 text-sm text-warning-on-soft">
      <div className="flex items-start gap-2 font-medium">
        <Icon name="triangle-exclamation" className="mt-0.5 size-4 shrink-0" aria-hidden />
        <ul>
          {warnings.map((warning) => (
            <li key={warning}>{warningLabel(t, warning)}</li>
          ))}
        </ul>
      </div>
      {hidesMedia ? (
        <p>{t('contentWarning.mediaHidden', 'Media is hidden. Open the story to view it.')}</p>
      ) : null}
    </div>
  );
}
