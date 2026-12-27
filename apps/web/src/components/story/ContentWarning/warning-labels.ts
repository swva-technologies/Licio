// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ContentWarning } from '@licio/shared';
import type { useT } from '../../../i18n/index.js';

/** The reader's words for each warning; the wire value is never shown. */
export function warningLabel(t: ReturnType<typeof useT>, warning: ContentWarning): string {
  switch (warning) {
    case 'graphic':
      return t('contentWarning.graphic', 'Graphic content');
    case 'crisis':
      return t('contentWarning.crisis', 'Crisis or disaster');
  }
}
