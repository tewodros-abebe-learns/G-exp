// Match lightweight source references, never media_* embedded inside an HTTPS URL.
// References also appear inside HTML attributes (<img src="media_x.png">) and
// directly against a layout marker, so the boundaries allow quotes, brackets
// and punctuation while still excluding path characters such as `/`, `:` and
// `=`: excluding `=` keeps ids inside query strings (?image=media_x.png) from
// being treated as references — quoted attributes are covered by the quote
// boundary itself.
const referencePattern = () => /(^|[\s("'>])(media_[a-zA-Z0-9._-]+)(?=[\s)"'<>,;:]|$)/gm;

/** Rewrite every archived/renamed media reference in a piece of note content. */
export function rewriteMediaReferences(content: string, replacements: Map<string, string>): string {
  if (!content || replacements.size === 0) return content;
  return content.replace(referencePattern(), (match, prefix: string, id: string) => {
    const target = replacements.get(id);
    return target ? prefix + target : match;
  });
}
export const getMediaReferences = (content: string) => [...new Set([...content.matchAll(referencePattern())].map(match => match[2]))];
/** Pure orchestration: no local source or Blob is deleted, even after upload. */
export async function promoteMediaContent(content: string, upload: (id: string) => Promise<string>): Promise<string> {
  const urls = new Map<string, string>();
  for (const id of getMediaReferences(content)) {
    const url = await upload(id);
    if (!url) continue;
    if (url !== id && !/^https:\/\//.test(url)) throw new Error('Cloud image upload did not return an HTTPS URL');
    urls.set(id, url);
  }
  return content.replace(referencePattern(), (_, prefix, id) => {
    const target = urls.get(id);
    return target ? prefix + target : prefix + id;
  });
}
