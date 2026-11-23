export type SubtitleMarkupUnsupported =
  | 'unsupported-markup'
  | 'unsupported-entity'
  | 'invalid-entity'
  | 'unbalanced-format'
  | 'orphan-rt'
  | 'custom-cue-class'
  | 'conflicting-color';

export type SubtitleMarkupAnnotation =
  | {
      readonly kind: 'class';
      readonly values: readonly string[];
      readonly offset: number;
      readonly end: number;
    }
  | {
      readonly kind: 'voice' | 'lang';
      readonly value: string;
      readonly offset: number;
      readonly end: number;
    }
  | {
      readonly kind: 'timestamp';
      readonly value: string;
      readonly seconds: number;
      readonly offset: number;
    };

export type SubtitleMarkupProjection =
  | {
      readonly ok: true;
      readonly markup: string;
      /** UTF-16 offsets refer to decoded display text, not HTML source indices. */
      readonly annotations: readonly SubtitleMarkupAnnotation[];
      readonly unsupported: readonly SubtitleMarkupUnsupported[];
    }
  | { readonly ok: false; readonly code: 'invalid-input' | 'budget' };

/** Self-contained for serialization into the private document world. */
export function createSubtitleMarkupProjector(maximumCharacters = 4 * 1048576 + 4096) {
  const maximum = 4 * 1048576 + 4096;
  if (
    !Number.isSafeInteger(maximumCharacters) ||
    maximumCharacters < 0 ||
    maximumCharacters > maximum
  )
    throw new Error('字幕格式字符预算无效');
  const limits = Object.freeze({
    characters: maximumCharacters,
    depth: 16,
    tokens: Math.floor(maximumCharacters / 3),
    outputCharacters: maximumCharacters * 6 + 128,
  });
  const named: Readonly<Record<string, string>> = Object.freeze({
    amp: '&',
    lt: '<',
    gt: '>',
    nbsp: '\u00a0',
    quot: '"',
    apos: "'",
    lrm: '\u200e',
    rlm: '\u200f',
    AMP: '&',
    LT: '<',
    GT: '>',
    QUOT: '"',
  });
  const colors: Readonly<Record<string, string>> = Object.freeze({
    white: '#ffffff',
    lime: '#00ff00',
    cyan: '#00ffff',
    red: '#ff0000',
    yellow: '#ffff00',
    magenta: '#ff00ff',
    blue: '#0000ff',
    black: '#000000',
  });
  const own = (table: Readonly<Record<string, string>>, key: string): string | undefined =>
    Object.hasOwn(table, key) ? table[key] : undefined;
  const escapeText = (text: string): string =>
    text
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');

  function project(value: unknown): SubtitleMarkupProjection {
    if (typeof value !== 'string') return Object.freeze({ ok: false, code: 'invalid-input' });
    if (value.length > limits.characters) return Object.freeze({ ok: false, code: 'budget' });
    // Reject invisible parser substitutions rather than silently changing source facts.
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index);
      if (code === 0) return Object.freeze({ ok: false, code: 'invalid-input' });
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = value.charCodeAt(++index);
        if (!(next >= 0xdc00 && next <= 0xdfff))
          return Object.freeze({ ok: false, code: 'invalid-input' });
      } else if (code >= 0xdc00 && code <= 0xdfff)
        return Object.freeze({ ok: false, code: 'invalid-input' });
    }
    type Annotation =
      | { kind: 'class'; values: readonly string[]; offset: number; end: number }
      | { kind: 'voice' | 'lang'; value: string; offset: number; end: number }
      | { kind: 'timestamp'; value: string; seconds: number; offset: number };
    const stack: { source: string; target: string; annotation?: Annotation }[] = [];
    const output: string[] = [],
      annotations: Annotation[] = [];
    const unsupported = new Set<SubtitleMarkupUnsupported>();
    let position = 0,
      tokenCount = 0,
      textOffset = 0,
      outputCharacters = 0;
    const append = (text: string): void => {
      output.push(text);
      outputCharacters += text.length;
    };
    const decodeEntities = (text: string): string =>
      text.replace(
        /&(?:#([0-9]+)|#x([a-fA-F0-9]+)|([a-zA-Z]+));/g,
        (
          whole: string,
          decimal: string | undefined,
          hexadecimal: string | undefined,
          name: string | undefined,
        ): string => {
          if (name !== undefined) {
            const decoded = own(named, name);
            if (decoded === undefined) unsupported.add('unsupported-entity');
            return decoded ?? whole;
          }
          const point = Number.parseInt(
            decimal ?? hexadecimal ?? '',
            decimal !== undefined ? 10 : 16,
          );
          if (
            !Number.isSafeInteger(point) ||
            point <= 0 ||
            point > 0x10ffff ||
            (point >= 0xd800 && point <= 0xdfff)
          ) {
            unsupported.add('invalid-entity');
            return '\ufffd';
          }
          return String.fromCodePoint(point);
        },
      );
    const appendText = (text: string): void => {
      if (/<[!/?a-zA-Z]/.test(text)) unsupported.add('unsupported-markup');
      const decoded = decodeEntities(text);
      textOffset += decoded.length;
      append(escapeText(decoded));
    };
    const open = (
      source: string,
      target: string,
      markup: string,
      annotation?: Annotation,
    ): boolean => {
      if (stack.length >= limits.depth) return false;
      if (annotation) annotations.push(annotation);
      append(markup);
      stack.push({ source, target, annotation });
      return true;
    };
    const closeTop = (): void => {
      const top = stack.pop();
      if (!top) return;
      if (top.annotation && 'end' in top.annotation) top.annotation.end = textOffset;
      append('</' + top.target + '>');
    };
    for (const match of value.matchAll(/<[^<>]*>/g)) {
      if (++tokenCount > limits.tokens) return Object.freeze({ ok: false, code: 'budget' });
      appendText(value.slice(position, match.index));
      position = match.index + match[0].length;
      const token = match[0].slice(1, -1);
      const close = /^\/(b|i|u|ruby|rt|c|v|lang)$/i.exec(token);
      if (close) {
        if (stack.at(-1)?.source === close[1].toLowerCase()) closeTop();
        else {
          unsupported.add('unbalanced-format');
          appendText(match[0]);
        }
      } else {
        const standard = /^(b|i|u|ruby|rt)$/i.exec(token);
        const classes = /^c((?:\.[a-zA-Z0-9_-]{1,64}){0,8})$/.exec(token);
        const voice = /^v[ \t]+([^<>\r\n]{1,128})$/.exec(token);
        const language = /^lang[ \t]+([a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2})$/.exec(token);
        const timestamp = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/.exec(token);
        if (standard) {
          const name = standard[1].toLowerCase();
          if (name === 'rt' && !stack.some((item) => item.source === 'ruby')) {
            unsupported.add('orphan-rt');
            appendText(match[0]);
          } else if (!open(name, name, '<' + name + '>'))
            return Object.freeze({ ok: false, code: 'budget' });
        } else if (classes) {
          const values = Object.freeze(classes[1].slice(1).split('.').filter(Boolean));
          let foreground: string | undefined, background: string | undefined;
          for (const name of values) {
            const color = own(colors, name);
            const backgroundColor = name.startsWith('bg_') ? own(colors, name.slice(3)) : undefined;
            if (color !== undefined) {
              if (foreground !== undefined && foreground !== color)
                unsupported.add('conflicting-color');
              foreground = color;
            } else if (backgroundColor !== undefined) {
              if (background !== undefined && background !== backgroundColor)
                unsupported.add('conflicting-color');
              background = backgroundColor;
            } else unsupported.add('custom-cue-class');
          }
          const styles = [
            foreground ? 'color:' + foreground : '',
            background ? 'background-color:' + background : '',
          ].filter(Boolean);
          const markup = styles.length ? '<span style="' + styles.join(';') + '">' : '<span>';
          if (
            !open('c', 'span', markup, {
              kind: 'class',
              values,
              offset: textOffset,
              end: textOffset,
            })
          )
            return Object.freeze({ ok: false, code: 'budget' });
        } else if (voice) {
          if (
            !open('v', 'span', '<span>', {
              kind: 'voice',
              value: decodeEntities(voice[1]),
              offset: textOffset,
              end: textOffset,
            })
          )
            return Object.freeze({ ok: false, code: 'budget' });
        } else if (language) {
          if (
            !open('lang', 'span', '<span lang="' + language[1] + '">', {
              kind: 'lang',
              value: language[1],
              offset: textOffset,
              end: textOffset,
            })
          )
            return Object.freeze({ ok: false, code: 'budget' });
        } else if (timestamp) {
          const seconds =
            Number(timestamp[1] ?? 0) * 3600 +
            Number(timestamp[2]) * 60 +
            Number(timestamp[3]) +
            Number(timestamp[4]) / 1000;
          if (Number.isFinite(seconds) && seconds <= Number.MAX_SAFE_INTEGER / 1000)
            annotations.push({ kind: 'timestamp', value: token, seconds, offset: textOffset });
          else {
            unsupported.add('unsupported-markup');
            appendText(match[0]);
          }
        } else {
          unsupported.add('unsupported-markup');
          appendText(match[0]);
        }
      }
      if (outputCharacters > limits.outputCharacters)
        return Object.freeze({ ok: false, code: 'budget' });
    }
    appendText(value.slice(position));
    if (stack.length) unsupported.add('unbalanced-format');
    while (stack.length) closeTop();
    if (outputCharacters > limits.outputCharacters)
      return Object.freeze({ ok: false, code: 'budget' });
    return Object.freeze({
      ok: true,
      markup: output.join(''),
      annotations: Object.freeze(annotations.map((item) => Object.freeze(item))),
      unsupported: Object.freeze([...unsupported]),
    });
  }
  return Object.freeze({ limits, project });
}
