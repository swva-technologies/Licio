// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Replace a container's in-memory adapters with a durable bundle, in place.
 *
 * `Object.assign` does the same and checks nothing: a bundle whose `config` was
 * a store once overwrote a container's `config()` function, and the production
 * server crashed on every start.  Here a key both sides have must have the
 * container's type, or the call does not compile.
 */
export function installStores<Container extends object>(
  container: Container,
  stores: Partial<NoInfer<Container>>,
): void {
  Object.assign(container, stores);
}
