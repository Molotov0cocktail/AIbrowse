export function evaluateRenderGate(result, exitCode) {
  const o = result?.outcomes;
  const three = (rows, predicate) =>
    Array.isArray(rows) && rows.length === 3 && rows.every(predicate);
  return {
    completed: exitCode === 0 && result?.completed === true && result?.error === null,
    directRejects:
      Array.isArray(o?.direct?.denied) &&
      o.direct.denied.length === 7 &&
      o.direct.denied.every((v) => v === true),
    originalRichOutput:
      three(o?.positive?.events, (e) => e.accepted === true) &&
      three(
        o?.positive?.paragraphs,
        (p) =>
          p.html.includes('<b style="color:#123">译文</b>') &&
          p.html.includes('<a href="https://example.com" rel="noopener noreferrer">链接</a>') &&
          p.html.includes('<ruby>漢<rt>kan</rt></ruby>'),
      ),
    providerRejected:
      three(o?.provider?.events, (e) => e.accepted === false) &&
      three(
        o?.provider?.paragraphs,
        (p) =>
          p.html.includes('immersive-translate-target-wrapper-error') &&
          !p.html.includes('provider-css') &&
          !p.html.includes('provider-img'),
      ),
    wrapperRejected:
      three(o?.wrapper?.events, (e) => e.accepted === false) &&
      three(
        o?.wrapper?.paragraphs,
        (p) =>
          p.html.includes('immersive-translate-target-wrapper-error') &&
          !p.html.includes('wrapper-css') &&
          !p.html.includes('wrapper-img'),
      ),
    inertNoRequests:
      Array.isArray(o?.afterInertRequests) &&
      o.afterInertRequests.length === 1 &&
      o.afterInertRequests[0] === '/fixture' &&
      o?.inertNoRequests === true,
    outputNoRequests:
      Array.isArray(result?.requests) &&
      !result.requests.some((url) => /^\/(provider-|wrapper-|inert-)/.test(url)) &&
      o?.outputNoRequests === true,
    originalImageGrant:
      o?.originalImages?.approved?.includes('/original-image') === true &&
      o.originalImages.forgedRejected === true &&
      o.originalImages.extraAttributeRejected === true,
    websiteReactionObserved: result?.requests?.includes('/site-css-reaction') === true,
    fullBundleQualified: false,
  };
}
