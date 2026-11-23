export const expected = Object.freeze({
  admission: [
    'sameSession',
    'sameUrl',
    'distinctContents',
    'senderMatches',
    'frameMatches',
    'taskIdentityDenied',
    'taskLeaseDenied',
    'childDenied',
    'otherSenderDenied',
    'wrongNonceDenied',
    'duplicateChallengeDenied',
    'fixedTarget',
  ],
  navigation: [
    'navigationObserved',
    'failed',
    'aborted',
    'identityDenied',
    'tokenDenied',
    'adapterAborted',
  ],
  reload: ['immediate', 'navigationObserved', 'oldDenied'],
  disable: ['aborted', 'denied'],
  crash: ['aborted', 'identityDenied'],
  history: ['inPageObserved', 'oldAborted', 'identityAccepted'],
  close: ['aborted', 'identityDenied'],
  dispose: ['aborted', 'identityDenied'],
});
const record = (value) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) =>
  record(value) &&
  Reflect.ownKeys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
export function evaluateLease(result, exitCode, forced) {
  try {
    if (
      exitCode !== 0 ||
      forced !== false ||
      !exact(result, [
        'version',
        'completed',
        'willQuit',
        'error',
        'requests',
        'externalAllowed',
        'denied',
        'outcomes',
      ]) ||
      result.version !== 2 ||
      result.completed !== true ||
      result.willQuit !== true ||
      result.error !== null ||
      !Number.isSafeInteger(result.requests) ||
      result.requests < 10 ||
      result.requests > 60 ||
      result.externalAllowed !== 0 ||
      !Number.isSafeInteger(result.denied) ||
      result.denied < 0 ||
      !exact(result.outcomes, Object.keys(expected))
    )
      return false;
    return Object.entries(expected).every(([name, keys]) => {
      const actual = result.outcomes[name];
      const fields = name === 'navigation' ? [...keys, 'adapterCalls', 'lateCode'] : keys;
      return (
        exact(actual, fields) &&
        keys.every((key) => actual[key] === true) &&
        (name !== 'navigation' || (actual.adapterCalls === 1 && actual.lateCode === 'cancelled'))
      );
    });
  } catch {
    return false;
  }
}
