// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The reader's 18+ declaration (SPEC §19.4).  Licio is for adults only: a browser
// is asked once, on first entry, and everything after that treats its reader as an
// adult.  Only a "yes" is ever stored, and only in this browser — it says nothing
// about who the reader is and is never sent anywhere on its own.  With storage
// unavailable, cleared or corrupt the answer is simply asked for again.
import { z } from 'zod';
import { create } from 'zustand';
import { loadPersisted, type PersistConfig, savePersisted } from './persist.js';

const declarationSchema = z.object({ declared: z.literal(true) }).strict();

const PERSIST: PersistConfig<z.infer<typeof declarationSchema>> = {
  key: 'adult',
  schema: declarationSchema,
  version: 1,
};

export interface AdultDeclarationState {
  declared: boolean;
  /** Record that the reader said they are 18 or older. */
  declareAdult: () => void;
}

export const useAdultDeclarationStore = create<AdultDeclarationState>((set) => ({
  declared: loadPersisted(PERSIST) !== undefined,
  declareAdult: () => {
    savePersisted(PERSIST, { declared: true });
    set({ declared: true });
  },
}));
