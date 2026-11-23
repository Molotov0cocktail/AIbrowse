const pairs = [
  ['The red fox walks through the quiet forest.', '红狐狸穿过安静的森林。'],
  ['Our science museum opens every morning at nine.', '我们的科学博物馆每天早上九点开放。'],
  ['Please keep the blue notebook beside the window.', '请把蓝色笔记本放在窗边。'],
];
export function evaluateControlledContent(result, exitCode) {
  const o = result?.outcomes;
  const translated = o?.translated;
  const restored = o?.restored;
  return {
    completed: exitCode === 0 && result?.completed === true && result?.error === null,
    bilingual:
      Array.isArray(translated) &&
      translated.length === 3 &&
      pairs.every(
        ([source, target], i) =>
          translated[i]?.text === source + target &&
          translated[i]?.translated?.length === 1 &&
          translated[i]?.translated[0] === target,
      ),
    restored:
      Array.isArray(restored) &&
      restored.length === 3 &&
      pairs.every(
        ([source], i) =>
          restored[i]?.text === source &&
          restored[i]?.html === source &&
          restored[i]?.translated?.length === 0,
      ),
    taskExcluded:
      o?.task?.module === 'undefined' && o?.task?.translated === 0 && o?.nativeExtensions === 0,
    budget: Number.isInteger(result?.requests) && result.requests >= 2 && result.requests <= 100,
    productionSecurity: false,
  };
}
export function evaluateControlledSecurity(result) {
  return {
    completed: result?.completed === true && result?.error === null,
    apiBlocked: ['fetch', 'xhr', 'websocket'].every(
      (key) => result?.outcomes?.world?.[key] === 'rejected',
    ),
    domBypassObserved:
      result?.requests?.includes('/world-iframe') === true &&
      result?.requests?.includes('/world-css-image') === true,
    pagePositive: result?.outcomes?.pagePositive === true,
    taskExcluded:
      result?.outcomes?.task?.marker === 'undefined' && result?.outcomes?.task?.injected === 0,
  };
}
