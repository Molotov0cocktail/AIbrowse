/** Drop one trailing text run to exercise the original count-mismatch fallback. */
export function translateIntegratedFixture(text: string, origin: string): string {
  if (text.includes('Malicious fixture')) return `<img src="${origin}/sentinel">bad`;
  const translated = '译文：' + text;
  return text.includes('blue notebook')
    ? translated.replace(' beside the window.', '')
    : translated;
}
