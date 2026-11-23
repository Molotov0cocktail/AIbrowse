import { assetHash } from './client-assets';
import { CLIENT_LIFECYCLE_PLAN, CLIENT_LIFECYCLE_SHA } from './client-lifecycle-plan';

/** Only async suspension and browser resource registration sites in fixed bytes. */
export function patchClientLifecycle(source: string, fragment?: string): string {
  if (assetHash(source) !== CLIENT_LIFECYCLE_SHA) throw Error('生命周期原模块身份不符');
  const render = (start: number, end: number, skip = -1): string => {
    let result = '',
      cursor = start;
    for (const [
      index,
      [from, to, targetStart, targetEnd, key, optional, rightStart, rightEnd],
    ] of CLIENT_LIFECYCLE_PLAN.entries()) {
      if (index === skip || from < cursor || to > end) continue;
      result += source.slice(cursor, from);
      const target = render(targetStart, targetEnd, index);
      result += key.startsWith('@acquire:')
        ? `__aibrowseLife.acquire(${target},${JSON.stringify(key.slice(9))})`
        : key === '@owned'
          ? `__aibrowseLife.owned(${target})`
          : key === '@group' && rightStart !== undefined && rightEnd !== undefined
            ? `__aibrowseLife.registerGroup(${target},${render(rightStart, rightEnd)})`
            : key === '@release'
              ? `__aibrowseLife.releaseResource(${target})`
              : key.startsWith('@handler:') && rightStart !== undefined && rightEnd !== undefined
                ? `__aibrowseLife.assign(${target},${JSON.stringify(key.slice(9))},${render(rightStart, rightEnd)})`
                : key === '@await'
                  ? `(__aibrowseLife.resume(await __aibrowseLife.wait(${target})))`
                  : key === '@retirementBlock'
                    ? `{if(!__aibrowseLife.isActive())return;${target}}`
                    : `__aibrowseLife.resource(${target},${JSON.stringify(key)})${optional ? '?.' : ''}`;
      cursor = to;
    }
    return result + source.slice(cursor, end);
  };
  if (fragment !== undefined) {
    const start = source.indexOf(fragment);
    if (start < 0 || source.indexOf(fragment, start + fragment.length) >= 0)
      throw Error('生命周期接点不唯一');
    return render(start, start + fragment.length);
  }
  return render(0, source.length);
}
