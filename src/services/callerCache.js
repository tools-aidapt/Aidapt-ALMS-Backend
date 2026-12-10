'use strict';

/**
 * Short-lived memory of who a token belongs to.
 *
 * Every authenticated request used to read the employee row and then ask
 * whether that person is on the Leadership team. Screens fire several requests
 * at once, so those two lookups dominated the wait. A minute is long enough to
 * collapse that burst, and short enough that a missed invalidation expires.
 * Writes that change role, status, or team membership delete the entry so a
 * deactivated account loses access on the next request.
 */

const TTL_MS = 60 * 1000;
const cache = new Map();

function rememberCaller(id, loader) {
  const hit = cache.get(id);
  // Parallel requests on one screen must share the lookup already in flight.
  if (hit && hit.pending) return hit.pending;
  if (hit && hit.value && Date.now() - hit.at < TTL_MS) return Promise.resolve(hit.value);
  const pending = Promise.resolve()
    .then(loader)
    .then((value) => {
      if (value && !value.skipCache) cache.set(id, { at: Date.now(), value });
      else if (cache.get(id) && cache.get(id).pending === pending) cache.delete(id);
      return value;
    })
    .catch((err) => {
      const current = cache.get(id);
      if (current && current.pending === pending) cache.delete(id);
      throw err;
    });
  cache.set(id, { pending });
  return pending;
}

function peekCaller(id) {
  const hit = cache.get(id);
  if (!hit || !hit.value || Date.now() - hit.at >= TTL_MS) return null;
  return hit.value;
}

function invalidateCaller(id) {
  if (id) cache.delete(id);
}

function invalidateAllCallers() {
  cache.clear();
}

module.exports = {
  TTL_MS,
  rememberCaller,
  peekCaller,
  invalidateCaller,
  invalidateAllCallers,
};
