/** The fixed custom transport keeps the original batching and only adds term identities. */
export const CLIENT_GLOSSARY_PATCH = Object.freeze({
  name: '原custom模型请求传递已匹配手工术语引用',
  before:
    'let o=await this.checkLang(r,n.join(" "));if(!o)return{text:n,from:r,to:i};r=o;let a=this.handleRequest(n,r,i),s=await super.request(a);',
  after:
    'let o=await this.checkLang(r,n.join(" "));if(!o)return{text:n,from:r,to:i};r=o;let a=this.handleRequest(n,r,i),s=await super.request(this instanceof c3&&a.url==="https://aibrowse-translation.invalid/text"?__aibrowseAddTermReferences(a,t.glossaries):a);',
});

export function addClientTermReferences(
  request: { body: string; [key: string]: unknown },
  glossaries: unknown,
): { body: string; [key: string]: unknown } {
  const invalid = (): never => {
    throw new Error('原术语引用无效或超过预算');
  };
  if (glossaries === undefined) glossaries = [];
  if (!Array.isArray(glossaries) || glossaries.length > 65536) return invalid();
  const refs: { glossaryId: string; entryIndex: number }[] = [];
  const seen = new Set<string>();
  for (const glossary of glossaries as unknown[]) {
    if (!glossary || typeof glossary !== 'object') return invalid();
    if (!Object.hasOwn(glossary, 'articleTerminologyIdentity')) continue;
    const identity = (glossary as Record<string, unknown>).articleTerminologyIdentity;
    if (!identity || typeof identity !== 'object') return invalid();
    const { glossaryId, entryIndex } = identity as Record<string, unknown>;
    if (
      typeof glossaryId !== 'string' ||
      !/^(?:default|custom-[a-zA-Z0-9_-]{1,64})$/.test(glossaryId) ||
      !Number.isInteger(entryIndex) ||
      Number(entryIndex) < 0 ||
      Number(entryIndex) > 9999
    )
      return invalid();
    const key = `${glossaryId}:${entryIndex}`;
    if (seen.has(key)) continue;
    if (refs.length >= 128) return invalid();
    seen.add(key);
    refs.push({ glossaryId, entryIndex: Number(entryIndex) });
  }
  return { ...request, body: JSON.stringify({ ...JSON.parse(request.body), termRefs: refs }) };
}
