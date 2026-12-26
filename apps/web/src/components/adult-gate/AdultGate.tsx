// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The first-entry 18+ gate (SPEC §19.4, §20.3).  It wraps the ROUTER, not a page:
// until the reader says they are 18 or older no route renders, so no feed, story or
// form is requested, whichever address they arrived at.  The address is left alone,
// so a shared link opens where it pointed once they answer.
//
// The check is self-declared (maintainer decision, December 2026).  It stores no
// date of birth, and an answer of "under 18" is not stored at all.
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useT } from '../../i18n/index.js';
import { useAdultDeclarationStore } from '../../stores/adult-declaration.js';
import { BrandLogo } from '../ui/BrandLogo/index.js';
import { Button } from '../ui/Button/index.js';

export function AdultGate({ children }: { children: ReactNode }): React.ReactElement {
  const t = useT();
  const declared = useAdultDeclarationStore((state) => state.declared);
  const declareAdult = useAdultDeclarationStore((state) => state.declareAdult);
  const [refused, setRefused] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const answered = useRef(false);

  // The question and the refusal replace each other in place, which unmounts the
  // button that was pressed.  Move focus to the new heading so a keyboard or
  // screen-reader user is told what happened; the first render takes no focus.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-runs when the screen changes
  useEffect(() => {
    if (answered.current) headingRef.current?.focus();
  }, [refused]);

  if (declared) return <>{children}</>;

  const answer = (isRefusal: boolean): void => {
    answered.current = true;
    setRefused(isRefusal);
  };

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-canvas p-6 text-center text-ink">
      <BrandLogo className="h-16" priority />
      <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold outline-none">
        {refused
          ? t('adultGate.refused.title', 'You can’t use Licio yet')
          : t('adultGate.title', 'Licio is for adults')}
      </h1>
      <p className="max-w-prose text-ink-muted">
        {refused
          ? t(
              'adultGate.refused.body',
              'Licio is only for people aged 18 or older. You can close this page.',
            )
          : t(
              'adultGate.body',
              'You need to be 18 or older to read or join. We ask once in this browser and don’t ask for your date of birth.',
            )}
      </p>
      {refused ? (
        <Button variant="secondary" onClick={() => answer(false)}>
          {t('adultGate.back', 'Go back')}
        </Button>
      ) : (
        <div className="flex flex-col gap-3 sm:flex-row">
          <Button variant="primary" onClick={declareAdult}>
            {t('adultGate.confirm', 'I am 18 or older')}
          </Button>
          <Button variant="secondary" onClick={() => answer(true)}>
            {t('adultGate.deny', 'I am under 18')}
          </Button>
        </div>
      )}
    </main>
  );
}
