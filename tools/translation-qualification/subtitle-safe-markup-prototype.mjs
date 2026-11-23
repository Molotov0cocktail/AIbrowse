// Tools-only format projection; native layout and all site formats still require qualification.
const NAMED = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  nbsp: '\u00a0',
  quot: '"',
  apos: "'",
  lrm: '\u200e',
  rlm: '\u200f',
});
const COLORS = Object.freeze({
  white: '#ffffff',
  lime: '#00ff00',
  cyan: '#00ffff',
  red: '#ff0000',
  yellow: '#ffff00',
  magenta: '#ff00ff',
  blue: '#0000ff',
  black: '#000000',
});
const escapeText = (text) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
function decodeEntities(text) {
  return text.replace(
    /&(?:#([0-9]{1,8})|#x([a-fA-F0-9]{1,6})|([a-z]+));/g,
    (whole, decimal, hexadecimal, name) => {
      if (name) return Object.hasOwn(NAMED, name) ? NAMED[name] : whole;
      const point = Number.parseInt(decimal ?? hexadecimal, decimal ? 10 : 16);
      if (point <= 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return '\ufffd';
      return String.fromCodePoint(point);
    },
  );
}

/** Return only closed formatting tags, deterministic attributes and escaped text. */
export function projectSubtitleMarkup(text) {
  if (typeof text !== 'string' || text.length > 32768) return { ok: false, code: 'budget' };
  const stack = [],
    output = [],
    annotations = [],
    unsupported = new Set();
  let position = 0,
    count = 0;
  const appendText = (value) => output.push(escapeText(decodeEntities(value)));
  for (const match of text.matchAll(/<[^<>]*>/g)) {
    if (++count > 8192 || output.length > 16384) return { ok: false, code: 'budget' };
    appendText(text.slice(position, match.index));
    position = match.index + match[0].length;
    const token = match[0].slice(1, -1);
    const close = /^\/(b|i|u|ruby|rt|c|v|lang)$/i.exec(token);
    if (close) {
      const name = close[1].toLowerCase();
      if (stack.at(-1)?.source === name) output.push('</' + stack.pop().target + '>');
      else {
        unsupported.add('unbalanced-format');
        appendText(match[0]);
      }
      continue;
    }
    const standard = /^(b|i|u|ruby|rt)$/i.exec(token);
    if (standard) {
      if (stack.length >= 16) return { ok: false, code: 'budget' };
      const name = standard[1].toLowerCase();
      if (name === 'rt' && !stack.some((item) => item.source === 'ruby')) {
        unsupported.add('orphan-rt');
        appendText(match[0]);
        continue;
      }
      output.push('<' + name + '>');
      stack.push({ source: name, target: name });
      continue;
    }
    const classes = /^c((?:\.[a-zA-Z0-9_-]{1,64}){0,8})$/.exec(token);
    if (classes) {
      if (stack.length >= 16) return { ok: false, code: 'budget' };
      const names = classes[1].slice(1).split('.').filter(Boolean),
        styles = [];
      for (const name of names) {
        const foreground = Object.hasOwn(COLORS, name) ? COLORS[name] : null,
          background =
            name.startsWith('bg_') && Object.hasOwn(COLORS, name.slice(3))
              ? COLORS[name.slice(3)]
              : null;
        if (foreground) styles.push('color:' + foreground);
        else if (background) styles.push('background-color:' + background);
        else unsupported.add('custom-cue-class');
      }
      annotations.push({ kind: 'class', values: names });
      output.push(styles.length ? '<span style="' + styles.join(';') + '">' : '<span>');
      stack.push({ source: 'c', target: 'span' });
      continue;
    }
    const voice = /^v\s+([^<>\r\n]{1,128})$/.exec(token);
    if (voice) {
      if (stack.length >= 16) return { ok: false, code: 'budget' };
      annotations.push({ kind: 'voice', value: decodeEntities(voice[1]) });
      output.push('<span>');
      stack.push({ source: 'v', target: 'span' });
      continue;
    }
    const language = /^lang\s+([a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2})$/.exec(token);
    if (language) {
      if (stack.length >= 16) return { ok: false, code: 'budget' };
      annotations.push({ kind: 'lang', value: language[1] });
      output.push('<span lang="' + language[1] + '">');
      stack.push({ source: 'lang', target: 'span' });
      continue;
    }
    if (/^(?:\d{2,}:)?[0-5]\d:[0-5]\d\.\d{3}$/.test(token)) {
      annotations.push({ kind: 'timestamp', value: token });
      continue;
    }
    unsupported.add('unsupported-markup');
    appendText(match[0]);
  }
  appendText(text.slice(position));
  if (stack.length) unsupported.add('unbalanced-format');
  while (stack.length) output.push('</' + stack.pop().target + '>');
  const markup = output.join('');
  if (markup.length > 196608) return { ok: false, code: 'budget' };
  return { ok: true, markup, annotations, unsupported: [...unsupported] };
}
