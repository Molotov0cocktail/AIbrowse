import { assetHash } from './client-assets';
import { CLIENT_BACKGROUND_PLAN } from './client-background-plan';
import { createClientBackgroundPolicy } from './client-background-policy';

export type ClientBackgroundPackage = keyof typeof CLIENT_BACKGROUND_PLAN;
export function clientBackgroundPatches(original: string, file: ClientBackgroundPackage) {
  const plan = CLIENT_BACKGROUND_PLAN[file];
  if (assetHash(original) !== plan.sha256) throw Error('后台原程序身份不符');
  return plan.entries.map((entry) => {
    const before = original.slice(entry.start, entry.end);
    if (
      assetHash(before) !== entry.sha256 ||
      original.indexOf(before) !== entry.start ||
      original.indexOf(before, entry.start + before.length) >= 0
    )
      throw Error('后台原程序接点不唯一');
    const replacement =
      entry.kind === 'automatic-device-memory'
        ? before
            .replace(`${entry.name}({...t,confirmSupportMouse:!0})`, 'void 0')
            .replace(`${entry.name}({...t,confirmSupportMouse:!1})`, 'void 0')
        : entry.kind === 'skip-extension-badge'
          ? `function ${entry.name}(e){}`
          : entry.kind === 'skip-official-ui-schedule'
            ? 'void 0'
            : entry.kind === 'conditions'
              ? `async function ${entry.name}(e){return __aibrowseBackground.conditions(e)}`
              : entry.kind === 'region'
                ? `async function ${entry.name}(){return __aibrowseBackground.region()}`
                : entry.kind === 'finalize'
                  ? 'ZY(m),__aibrowseBackground.finalize(m,s)'
                  : entry.kind === 'disable-free-model'
                    ? `${entry.name}.isFreeModelMode=!1`
                    : entry.kind === 'skip-extension-menu' ||
                        entry.kind === 'skip-subtitle-telemetry'
                      ? `function ${entry.name}(){}`
                      : entry.kind === 'usage-summary-readonly'
                        ? 'return s[r]=c,u}'
                        : entry.kind === 'local-usage-scene'
                          ? 'u&&!Cse.has(u)&&(Cse.set(u,!0),u==="text_side"&&dC(u))'
                          : entry.kind === 'retirement-referrer-write'
                            ? '(__aibrowseRetiring?void 0:lb(e==="Translated"?Lt():""))'
                            : entry.kind === 'skip-popup-startup-telemetry'
                              ? 'void 0'
                              : entry.kind === 'skip-managed'
                                ? ''
                                : 'null';
    const after =
      original.slice(entry.start, entry.replaceStart) +
      replacement +
      original.slice(entry.replaceEnd, entry.end);
    return Object.freeze({ name: `本地后台_${file}_${entry.kind}_${entry.start}`, before, after });
  });
}
export function patchBackgroundUi(
  source: string,
  original: string,
  file: Exclude<ClientBackgroundPackage, 'content_main.js'>,
) {
  const patches = [];
  for (const patch of clientBackgroundPatches(original, file)) {
    const position = source.indexOf(patch.before);
    if (position < 0 || source.indexOf(patch.before, position + patch.before.length) >= 0)
      throw Error('后台界面接点不唯一');
    source = source.slice(0, position) + patch.after + source.slice(position + patch.before.length);
    patches.push({
      name: patch.name,
      beforeSha256: assetHash(patch.before),
      afterSha256: assetHash(patch.after),
    });
  }
  const helper = `const __aibrowseBackground=(${createClientBackgroundPolicy.toString()})();\n`;
  source = helper + source;
  patches.push({
    name: '本地后台只读条件闭包',
    beforeSha256: assetHash(''),
    afterSha256: assetHash(helper),
  });
  return Object.freeze({
    script: source,
    patches: Object.freeze(patches),
    sha256: assetHash(source),
  });
}
