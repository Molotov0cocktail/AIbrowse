export const FIXTURE = Object.freeze([
  { id: 'p0', text: 'Ada counted 17 blue notebooks on the table.' },
  { id: 'p1', text: 'The museum opens at nine in the morning.' },
  { id: 'p2', text: 'Please keep the {0} beside the window.' },
]);
export function evaluateFreeLive(result, identity, exitCode, forced, sourcesStable) {
  const ids = ['google', 'bing'];
  const valid =
    !!result &&
    !!identity &&
    exitCode === 0 &&
    !forced &&
    sourcesStable === true &&
    result.completed === true &&
    result.userData === false &&
    result.userKey === false &&
    result.fallbackCalls === 0 &&
    result.totalRequests === 2 &&
    result.programSha256 === identity.programSha256 &&
    identity.programSha256 === '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e' &&
    identity.budget?.totalSeconds === 90 &&
    identity.budget?.perServiceSeconds === 30 &&
    identity.budget?.perServiceRequests === 1 &&
    identity.budget?.totalRequests === 2 &&
    Array.isArray(result.services) &&
    result.services.length === 2 &&
    result.services.every(
      (r, i) =>
        r.service === ids[i] &&
        r.targetLanguage === (i === 0 ? 'zh-CN' : 'zh-Hans') &&
        r.requests === 1 &&
        r.category === 'success' &&
        Number.isFinite(r.durationMs) &&
        r.durationMs >= 0 &&
        r.durationMs <= 31000 &&
        Array.isArray(r.translations) &&
        r.translations.length === FIXTURE.length &&
        r.translations.every(
          (p, j) =>
            p.id === FIXTURE[j].id &&
            typeof p.text === 'string' &&
            p.text.length > 0 &&
            p.text.length <= 32768,
        ),
    );
  return { protocolPassed: valid, semanticReview: 'required', overallPassed: false };
}
