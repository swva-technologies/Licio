// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The warning screen in front of a labelled story (SPEC §19.4).  It stands in for the
// story's content, so the text, the media and the comments are not rendered until the
// reader asks for them.
import type { ContentWarning } from '@licio/shared';
import { useId } from 'react';
import { useT } from '../../../i18n/index.js';
import { raisedSurface } from '../../../lib/surfaces.js';
import { useUIStore } from '../../../stores/ui.js';
import { focusMainHeading } from '../../a11y/index.js';
import { Button } from '../../ui/Button/index.js';
import { Icon } from '../../ui/Icon/index.js';
import { warningLabel } from './warning-labels.js';

export function ContentWarningScreen({
  storyId,
  warnings,
  onLeave,
}: {
  storyId: string;
  warnings: readonly ContentWarning[];
  onLeave: () => void;
}): React.ReactElement {
  const t = useT();
  const headingId = useId();
  const revealStory = useUIStore((state) => state.revealStory);

  const show = (): void => {
    revealStory(storyId);
    // The pressed button goes away with this screen; the page heading is where a
    // keyboard or screen-reader user starts reading what replaced it.
    window.requestAnimationFrame(() => focusMainHeading());
  };

  return (
    <section
      aria-labelledby={headingId}
      className={`flex flex-col items-start gap-4 p-4 ${raisedSurface}`}
    >
      <h2 id={headingId} className="flex items-center gap-2 text-lg font-semibold text-ink">
        <Icon name="triangle-exclamation" className="size-5 shrink-0" aria-hidden />
        {t('contentWarning.title', 'Content warning')}
      </h2>
      <p className="text-ink">{t('contentWarning.body', 'This story carries a warning for:')}</p>
      <ul className="list-disc ps-6 text-ink">
        {warnings.map((warning) => (
          <li key={warning}>{warningLabel(t, warning)}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button onClick={show}>{t('contentWarning.show', 'Show story')}</Button>
        <Button variant="secondary" onClick={onLeave}>
          {t('contentWarning.leave', 'Go back')}
        </Button>
      </div>
    </section>
  );
}
