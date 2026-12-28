// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Who is signed in, for a test of something only a member may do.
import { useAuthStore } from '../stores/index.js';

/** An active member is signed in. */
export function signInMember(): void {
  useAuthStore.setState({
    status: 'authenticated',
    user: { id: 'member-1', account_state: 'active' } as never,
  });
}

/** Nobody is signed in. */
export function signOutMember(): void {
  useAuthStore.setState({ status: 'unauthenticated', user: null });
}
