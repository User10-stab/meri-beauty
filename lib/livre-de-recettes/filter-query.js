/**
 * Builds the query string of the Livre de recettes / Gestion filter bar.
 *
 * `base` must be the LAST query the bar asked for, not the URL the page shows:
 * while the server is still rendering one change (the Gestion report takes a
 * second or two), the URL still has the old values, and a second change built
 * from it would silently drop the first (pick « Du » then quickly « Au »: the
 * page came back with the old « Du »).
 *
 * @param {string} base  current query string (no leading « ? »)
 * @param {Record<string, string|null|undefined>} changes  empty / "ALL" removes the key
 * @returns {string}
 */
export function buildFilterQuery(base, changes) {
  const params = new URLSearchParams(base ?? "");
  for (const [key, value] of Object.entries(changes)) {
    if (value && value !== "ALL") params.set(key, String(value));
    else params.delete(key);
  }
  return params.toString();
}
