/** Keep the on-device image vault from growing without bound.
 *
 *  Deleting a note (or an image inside it) never removed the stored Blob, so a
 *  vault that has been used for a while accumulates megabytes of images no
 *  note points at any more. On a phone that eventually means "storage full"
 *  and failed saves. This module decides — purely, and therefore testably —
 *  which blobs are safe to drop.
 *
 *  Rules (all of them must hold):
 *   - no note in any local scope references the id,
 *   - no note in the 30-day trash references it (so restore still works),
 *   - nothing opened in the editor right now references it,
 *   - the blob is older than the grace period, so an image that was just
 *     inserted but not yet written into a note is never touched,
 *   - the blob has a known creation time (legacy records without one stay).
 */
export interface MediaCandidate {
  id: string;
  /** Milliseconds since epoch, or 0 when the record predates this field. */
  createdAt: number;
  size?: number;
}

export const MEDIA_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

export function selectOrphanMedia(
  candidates: MediaCandidate[],
  referenced: Iterable<string>,
  now = Date.now(),
  graceMs = MEDIA_GRACE_MS,
): MediaCandidate[] {
  const keep = new Set(referenced);
  return candidates.filter(candidate => {
    if (!candidate?.id) return false;
    if (keep.has(candidate.id)) return false;
    if (!candidate.createdAt) return false;
    return now - candidate.createdAt > graceMs;
  });
}

export const totalBytes = (items: MediaCandidate[]): number =>
  items.reduce((sum, item) => sum + (item.size || 0), 0);
