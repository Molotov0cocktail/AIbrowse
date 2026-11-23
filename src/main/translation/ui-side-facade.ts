import { createFixedClientProtocol, type FixedTranslationService } from './client-protocol';
import { parseTranslationTermReferences } from '../../shared/translation-glossary';
import {
  exactTranslationRecord as exact,
  translationLanguage as language,
  translationIdentifier as identifier,
  parseTranslationBatch,
  parseTranslationOutput,
  TEXT_LIMITS,
} from './text-protocol';
import type { TranslationParagraph, TranslationReply } from './text-runtime';

export type TranslationUiKind = 'popup' | 'options' | 'side-panel';
// Pinned side-panel.js SHA256: 8dda902b668dc3f0635159ef1dae626a5a9ef15135f2136a85b80a5258df66da.
// These are the original zr language identifiers in order, including source-only auto.
// Qualification compares the exact set/order to the fixed asset and executes original T1/jd.
export const SIDE_MODEL_LANGUAGES =
  'auto,zh-CN,zh-TW,zh-HK,en,ja,ko,es,de,fr,pt,pt-br,ru,yue,ar,it,ms,id,vi,af,th,ur,zh-CN-NE,bo,wyw,am,az,be,ber-Latn,ber-Tfng,bg,bn,bs,ca,ceb,co,cs,cy,da,nl,el,eo,et,eu,fa,fi,fil,fj,fy,ga,gd,gl,gu,ha,haw,he,hi,hmn,hr,ht,hu,hy,ig,is,jw,ka,kk,km,kn,ku,ckb,ky,la,lb,lo,lt,lv,mg,mi,mk,ml,mn,mn-Mong,mr,mt,mww,my,ne,no,ny,otq,pa,pl,ps,ro,sa,sd,si,sk,sl,sm,sn,so,sq,sr,sr-Cyrl,sr-Latn,st,su,sv,sw,ta,te,tg,tlh,tlh-Qaak,to,tr,ty,ug,uk,uz,xh,yi,yo,yua,zu,ur-roman';
export interface SideTextBeginInput {
  sourceLanguage: string;
  targetLanguages: string[];
  services: FixedTranslationService[];
}
export interface SideTextTranslateInput {
  generation: number;
  requestId: string;
  service: FixedTranslationService;
  sourceLanguage: string;
  targetLanguage: string;
  paragraphs: readonly TranslationParagraph[];
}
export interface SideTextCancelInput {
  generation: number;
}
export interface UiSidePort {
  kind?: TranslationUiKind;
  hasGesture(): boolean;
  sideTextBegin?(input: SideTextBeginInput): Promise<{ generation: number }>;
  sideTextTranslate?(input: SideTextTranslateInput): Promise<TranslationReply>;
  sideTextCancel?(input: SideTextCancelInput): Promise<boolean>;
}
export const originalSideService = (value: unknown): FixedTranslationService | null =>
  value === 'google' || value === 'google-free'
    ? 'google'
    : value === 'bing' || value === 'bing-free'
      ? 'bing'
      : value === 'custom1'
        ? 'aibrowse-model'
        : null;
const failure = (): never => {
  throw new Error('侧栏文本请求无效、未接入或已取消');
};
function list(value: unknown, max: number, check: (item: unknown) => boolean): value is string[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length < 1 ||
    value.length > max ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    return false;
  const seen = new Set<unknown>();
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (
      !descriptor ||
      !('value' in descriptor) ||
      !descriptor.enumerable ||
      !check(descriptor.value) ||
      seen.has(descriptor.value)
    )
      return false;
    seen.add(descriptor.value);
  }
  return true;
}
const generationId = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) > 0;

/** Original text transport decoding is isolated from the main process capability boundary. */
export function createUiSideFacade(port: UiSidePort) {
  const protocol = createFixedClientProtocol(parseTranslationTermReferences);
  let selected: (SideTextBeginInput & { generation: number; epoch: number }) | null = null;
  let epoch = 0,
    lastGeneration = 0,
    requestCount = 0,
    characters = 0;
  let handshake: Promise<{ generation: number }> | null = null;
  const cancelHost = (generation: number) =>
    port.sideTextCancel?.({ generation }).catch(() => false);
  const begin = (input: unknown): Promise<{ generation: number }> => {
    const pending = (async () => {
      if (
        port.kind !== 'side-panel' ||
        !port.hasGesture() ||
        !port.sideTextBegin ||
        !exact(input, ['sourceLanguage', 'targetLanguages', 'services']) ||
        !language(input.sourceLanguage) ||
        !list(input.targetLanguages, 4, (item) => language(item) && item !== 'auto') ||
        !list(input.services, 3, (item) => originalSideService(item) !== null)
      )
        return failure();
      const services = input.services.map((item) => originalSideService(item)!);
      if (new Set(services).size !== services.length) return failure();
      const next: SideTextBeginInput = {
        sourceLanguage: input.sourceLanguage,
        targetLanguages: [...input.targetLanguages],
        services,
      };
      const ticket = ++epoch;
      selected = null;
      cancelWaiters();
      const result = await port.sideTextBegin(next);
      if (!exact(result, ['generation']) || !generationId(result.generation)) return failure();
      if (ticket !== epoch || result.generation <= lastGeneration) {
        void cancelHost(result.generation);
        return failure();
      }
      lastGeneration = result.generation;
      selected = {
        ...next,
        targetLanguages: [...next.targetLanguages],
        services: [...next.services],
        generation: result.generation,
        epoch: ticket,
      };
      return { generation: result.generation };
    })().catch(() => failure());
    handshake = pending;
    return pending;
  };
  const fetch = async (input: unknown): Promise<unknown> => {
    try {
      const selection = selected;
      if (
        port.kind !== 'side-panel' ||
        !port.sideTextTranslate ||
        !selection ||
        !exact(input, ['generation', 'service', 'request']) ||
        input.generation !== selection.generation
      )
        return failure();
      const service = originalSideService(input.service);
      if (!service || !selection.services.includes(service)) return failure();
      let parsed: ReturnType<typeof protocol.parse> | null = null;
      let targetLanguage = '';
      for (const target of selection.targetLanguages) {
        try {
          const candidate = protocol.parse(
            service,
            { sourceLanguage: selection.sourceLanguage, targetLanguage: target },
            input.request,
          );
          if (Object.hasOwn(candidate, 'termRefs')) return failure();
          // Wire aliases can collide. The fixed selection order determines the approved canonical label.
          parsed = candidate;
          targetLanguage = target;
          break;
        } catch {
          /* Try only the remaining explicitly approved targets. */
        }
      }
      if (!parsed || Object.hasOwn(parsed, 'termRefs')) return failure();
      const batch = parseTranslationBatch({
        sourceLanguage:
          selection.sourceLanguage === 'auto'
            ? protocol.canonicalLanguage(service, parsed.sourceLanguage)
            : selection.sourceLanguage,
        targetLanguage,
        paragraphs: parsed.paragraphs,
      });
      if (!batch) return failure();
      const size = batch.paragraphs.reduce((sum, p) => sum + p.text.length, 0);
      if (requestCount >= TEXT_LIMITS.requests || characters + size > TEXT_LIMITS.document)
        return failure();
      const requestId = 'side-' + ++requestCount;
      characters += size;
      const response: unknown = await port.sideTextTranslate({
        generation: selection.generation,
        requestId,
        service,
        sourceLanguage: batch.sourceLanguage,
        targetLanguage,
        paragraphs: batch.paragraphs,
      });
      if (
        selected !== selection ||
        selection.epoch !== epoch ||
        !exact(response, ['ok', 'translations']) ||
        response.ok !== true
      )
        return failure();
      const translated = parseTranslationOutput(response.translations, batch);
      if (!translated) return failure();
      return protocol.encode(service, translated, batch.paragraphs);
    } catch {
      return failure();
    }
  };
  const cancel = async (input: unknown): Promise<boolean> => {
    if (
      port.kind !== 'side-panel' ||
      !exact(input, ['generation']) ||
      !generationId(input.generation) ||
      !selected ||
      input.generation !== selected.generation
    )
      return false;
    selected = null;
    epoch++;
    cancelWaiters();
    return (await cancelHost(input.generation)) === true;
  };

  // This queue preserves the original scheduler API; only main owns physical request capacity.
  type Waiter = {
    id: string;
    resolve(value: null): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
  };
  const active = new Set<string>(),
    used = new Set<string>(),
    waiters: Waiter[] = [];
  const ticks = new Map<FixedTranslationService, number[]>();
  const cancelWaiters = () => {
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('侧栏翻译队列已取消'));
    }
  };
  const scheduler = async (method: string, data: unknown): Promise<unknown> => {
    try {
      if (port.kind !== 'side-panel') return failure();
      if (handshake && method !== 'releasePermit') await handshake;
      if (method === 'getDelay') {
        if (
          !selected ||
          !exact(data, ['key', 'options']) ||
          !exact(data.options, ['limit', 'interval'])
        )
          return failure();
        const service = originalSideService(data.key);
        const { limit, interval } = data.options;
        if (
          !service ||
          !selected.services.includes(service) ||
          !Number.isInteger(limit) ||
          Number(limit) < 1 ||
          Number(limit) > 100 ||
          !Number.isInteger(interval) ||
          Number(interval) < 0 ||
          Number(interval) > 60000
        )
          return failure();
        const history = ticks.get(service) ?? [];
        while (history.length > Number(limit)) history.shift();
        const now = Date.now();
        const time =
          history.length < Number(limit) ? now : Math.max(now, history.shift()! + Number(interval));
        history.push(time);
        ticks.set(service, history);
        return time - now;
      }
      if (
        !['acquirePermit', 'releasePermit'].includes(method) ||
        !exact(data, ['key', 'limit', 'meta']) ||
        !exact(data.meta, ['requestId', 'reason']) ||
        !identifier(data.meta.requestId) ||
        data.meta.reason !== 'process-sentence-group' ||
        !Number.isInteger(data.limit) ||
        Number(data.limit) < 1 ||
        Number(data.limit) > 100
      )
        return failure();
      const service = originalSideService(data.key);
      if (!service) return failure();
      const id = service + ':' + data.meta.requestId;
      if (method === 'releasePermit') {
        if (!active.delete(id)) return failure();
        const waiter = waiters.shift();
        if (waiter) {
          clearTimeout(waiter.timer);
          active.add(waiter.id);
          waiter.resolve(null);
        }
        return null;
      }
      if (
        !selected ||
        !selected.services.includes(service) ||
        used.has(id) ||
        used.size >= 512 ||
        waiters.length >= 32
      )
        return failure();
      used.add(id);
      if (active.size < 4) {
        active.add(id);
        return null;
      }
      return await new Promise<null>((resolve, reject) => {
        const waiter: Waiter = {
          id,
          resolve,
          reject,
          timer: setTimeout(() => {
            const index = waiters.indexOf(waiter);
            if (index >= 0) waiters.splice(index, 1);
            reject(new Error('侧栏翻译队列等待超时'));
          }, 30000),
        };
        waiters.push(waiter);
      });
    } catch {
      return failure();
    }
  };
  return { begin, fetch, cancel, scheduler };
}

/** Selection preferences only. Original text and assistant/glossary semantics cannot be persisted here. */
export function parseSideLastTranslate(value: unknown): Record<string, unknown> | null {
  const optionalAssistant =
    !!value && typeof value === 'object' && Object.hasOwn(value, 'aiAssistantId');
  if (
    !exact(value, [
      'services',
      'langs',
      'sourceLang',
      'autoDetectLang',
      'professionalModeEnabled',
      'glossaryIds',
      'text',
      ...(optionalAssistant ? ['aiAssistantId'] : []),
    ]) ||
    !list(value.services, 3, (item) => originalSideService(item) !== null) ||
    new Set(value.services.map(originalSideService)).size !== value.services.length ||
    !list(value.langs, 4, (item) => language(item) && item !== 'auto') ||
    !language(value.sourceLang) ||
    !language(value.autoDetectLang) ||
    typeof value.professionalModeEnabled !== 'boolean' ||
    value.text !== '' ||
    !Array.isArray(value.glossaryIds) ||
    Object.getPrototypeOf(value.glossaryIds) !== Array.prototype ||
    Reflect.ownKeys(value.glossaryIds).length !== 1 ||
    value.glossaryIds.length !== 0 ||
    (value.aiAssistantId !== undefined &&
      value.aiAssistantId !== null &&
      value.aiAssistantId !== '')
  )
    return null;
  return {
    services: [...value.services],
    langs: [...value.langs],
    sourceLang: value.sourceLang,
    autoDetectLang: value.autoDetectLang,
    professionalModeEnabled: value.professionalModeEnabled,
    glossaryIds: [],
    text: '',
    ...(optionalAssistant ? { aiAssistantId: value.aiAssistantId } : {}),
  };
}
