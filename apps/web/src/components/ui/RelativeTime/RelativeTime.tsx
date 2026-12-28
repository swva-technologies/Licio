// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A compact "3h", with the full localized date and time in the tooltip and the
// machine-readable one in `dateTime`, so the short form loses nothing.
import { useT } from '../../../i18n/index.js';
import { relativeTimeShort } from '../../../lib/time.js';

export function RelativeTime({
  iso,
  ago = false,
  className,
}: {
  iso: string;
  /** "3h ago", for a line where a bare "3h" could be a length of time. */
  ago?: boolean;
  className?: string;
}): React.ReactElement {
  const t = useT();
  const short = relativeTimeShort(iso);
  return (
    <time dateTime={iso} title={new Date(iso).toLocaleString()} className={className}>
      {ago && short !== 'now' ? t('time.ago', '{time} ago', { time: short }) : short}
    </time>
  );
}
