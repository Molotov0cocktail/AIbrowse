export interface ClientPopupDetail {
  open?: boolean | null;
  isSheet?: boolean;
  style: string;
  overlayStyle: string;
}

/** Serialized into the content module. Public DOM events never carry configuration authority. */
export function createClientEventPolicy() {
  const keys = Reflect.ownKeys.bind(Reflect);
  const descriptor = Object.getOwnPropertyDescriptor.bind(Object);
  const array = Array.isArray.bind(Array);
  const record = (value: unknown, allowed: readonly string[]): value is Record<string, unknown> => {
    if (!value || typeof value !== 'object' || array(value)) return false;
    return keys(value).every((key) => {
      if (typeof key !== 'string' || !allowed.includes(key)) return false;
      const item = descriptor(value, key);
      return !!item && 'value' in item;
    });
  };
  const properties = new Set([
    'position',
    'top',
    'right',
    'bottom',
    'left',
    'width',
    'height',
    'min-width',
    'max-width',
    'min-height',
    'max-height',
    'margin',
    'margin-top',
    'margin-right',
    'margin-bottom',
    'margin-left',
    'padding',
    'padding-top',
    'padding-right',
    'padding-bottom',
    'padding-left',
    'border-width',
    'border-style',
    'border-color',
    'border-radius',
    'box-sizing',
    'z-index',
    'overflow',
    'overflow-x',
    'overflow-y',
    'display',
    'opacity',
    'color',
    'background-color',
    'transform',
  ]);
  const style = (value: unknown): string | null => {
    if (value === undefined || value === '') return '';
    if (typeof value !== 'string' || value.length > 4096) return null;
    // No escapes, comments, variables or resource-bearing syntax reach a CSS parser.
    if (/[^a-zA-Z0-9\s:;.,%#()+-]/.test(value)) return null;
    const declarations = value.split(';').filter((item) => item.trim());
    if (declarations.length > 32) return null;
    const output: string[] = [];
    for (const declaration of declarations) {
      const match = /^\s*([a-z-]+)\s*:\s*([^:;]+?)\s*$/i.exec(declaration);
      if (!match || !properties.has(match[1]!.toLowerCase())) return null;
      const content = match[2]!;
      const functions = content.match(/[a-zA-Z_-]+\s*\(/g) ?? [];
      if (
        functions.some(
          (name) =>
            !/^(?:rgb|rgba|hsl|hsla|translate|translateX|translateY|scale|scaleX|scaleY|rotate)\s*\($/i.test(
              name,
            ),
        )
      )
        return null;
      output.push(`${match[1]!.toLowerCase()}:${content}`);
    }
    return output.join(';');
  };
  const popup = (input: unknown): ClientPopupDetail | null => {
    try {
      if (!record(input, ['open', 'isSheet', 'style', 'overlayStyle'])) return null;
      const values: Record<string, unknown> = {};
      for (const key of ['open', 'isSheet', 'style', 'overlayStyle'])
        values[key] = descriptor(input, key)?.value;
      if (values.open !== undefined && values.open !== null && typeof values.open !== 'boolean')
        return null;
      if (values.isSheet !== undefined && typeof values.isSheet !== 'boolean') return null;
      const modal = style(values.style),
        overlay = style(values.overlayStyle);
      if (modal === null || overlay === null) return null;
      return {
        open: values.open as boolean | null | undefined,
        isSheet: values.isSheet as boolean | undefined,
        style: modal,
        overlayStyle: overlay,
      };
    } catch {
      return null;
    }
  };
  const thirdParty = (input: unknown): Record<string, unknown> | null => {
    try {
      if (typeof input !== 'string' || input.length > 16384) return null;
      const value: unknown = JSON.parse(input);
      if (!record(value, ['id', 'type', 'data']) || typeof value.type !== 'string') return null;
      if (
        value.id !== undefined &&
        (typeof value.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(value.id))
      )
        return null;
      if (['openPopup', 'closePopup', 'togglePopup'].includes(value.type)) {
        const data = popup(value.data ?? {});
        return data ? { type: value.type, id: value.id, data } : null;
      }
      if (
        !['getPageStatusAsync', 'getPageLanguageAsync', 'getAsyncTranslationMeta'].includes(
          value.type,
        )
      )
        return null;
      if (value.data !== undefined && !record(value.data, [])) return null;
      return { type: value.type, id: value.id, data: {} };
    } catch {
      return null;
    }
  };
  return Object.freeze({ popup, thirdParty });
}
