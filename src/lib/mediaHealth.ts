/** Pure verdict logic for "is this image reference actually lost?".
 *
 *  Kept separate from backend.ts so the rule that caused a false alarm after
 *  login ("1 image(s) could not be found") is pinned by tests:
 *  a reference may only be reported missing when the cloud answer was real.
 */
export interface MediaClassificationInput {
  /** Every media reference found in the vault. */
  ids: string[];
  /** Media ids whose upload is confirmed by a local receipt. */
  receipts: Set<string>;
  /** Media ids still queued for upload. */
  pending: Iterable<string>;
  /** Media ids the cloud reports. */
  cloud: Set<string>;
  /** True when at least one cloud lookup actually succeeded. */
  cloudChecked: boolean;
  /** Local storage probe (IndexedDB / media store). */
  hasLocal: (id: string) => Promise<boolean>;
}

export interface MediaClassification {
  /** Definitely lost: no receipt, no pending upload, no cloud row, no blob. */
  missing: string[];
  /** Present here but never uploaded; should be re-queued. */
  needsUpload: string[];
  /** True when no cloud answer was available, so `missing` is not conclusive. */
  unverified: boolean;
}

export async function classifyMediaReferences(input: MediaClassificationInput): Promise<MediaClassification> {
  const pending = new Set(input.pending);
  const missing: string[] = [];
  const needsUpload: string[] = [];
  for (const id of input.ids) {
    if (input.receipts.has(id) || pending.has(id) || input.cloud.has(id)) continue;
    if (await input.hasLocal(id)) {
      needsUpload.push(id);
      continue;
    }
    // No local copy and no cloud answer: we do not know, so we stay quiet.
    if (input.cloudChecked) missing.push(id);
  }
  return { missing, needsUpload, unverified: !input.cloudChecked };
}
