import type { ClientSettingsSnapshot } from './client-settings';
import type { FixedTranslationService } from './client-protocol';

// Pinned 1.34.4 ni catalogue, excluding auto; it contains Nf and twelve extra codes.
// ni SHA256: e7c25dffba367cf5480ede2c54d6cc93f0cac58ec99ee51079ed43b1a8eba900.
// This is the original client catalogue, not a free-service language coverage claim.
export const CLIENT_INPUT_LANGUAGES: readonly string[] = Object.freeze(
  (
    'zh-CN zh-TW zh-HK zh-CN-NE en yue bo wyw ja ko fr de es it ru pt pt-br nl pl ar ' +
    'af am az be bg bn bs ca ceb co no cs cy da el eo et eu fa fi fj fil fy ga gd gl gu ' +
    'ha haw he hi hmn hr ht hu hy id ig is jw ka kk km kn ku ckb ky la lb lo lt lv mg ' +
    'mi mk ml mn mn-Mong mr ms mt my pa ps ro si sk sl sa sm sn so sq sr sr-Cyrl ' +
    'sr-Latn st su sv sw ta te tg th tr ug uk ur ur-roman uz vi xh yi yo zu ' +
    'ber-Latn ber-Tfng mww ne ny otq sd tlh tlh-Qaak to ty yua'
  ).split(' '),
);
export function resolveClientInputPolicy(snapshot: ClientSettingsSnapshot): {
  service: FixedTranslationService;
  inputTargetLanguage: string;
} | null {
  const values = snapshot.values;
  if (
    values.enableInputTranslation === false ||
    (values.popupMode === 'simple' &&
      (values.simpleModeDisabledFeatures === undefined ||
        values.simpleModeDisabledFeatures.includes('input')))
  )
    return null;
  const selected = values.inputTranslationService;
  const service =
    !selected || selected === 'inherit' ? (values.service ?? 'aibrowse-model') : selected;
  const inputTargetLanguage = values.inputTargetLanguage ?? 'en';
  if (!CLIENT_INPUT_LANGUAGES.includes(inputTargetLanguage)) return null;
  return Object.freeze({ service, inputTargetLanguage });
}
