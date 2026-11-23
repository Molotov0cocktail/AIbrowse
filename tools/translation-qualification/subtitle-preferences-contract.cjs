/* global require, module, document, window */
/* eslint-disable @typescript-eslint/no-require-imports */
const base = require('./subtitle-ui-contract.cjs');
const ids = Object.freeze({
  auto: 'subtitle.autoEnableSubtitle',
  disabled: 'subtitle.disabledSubtitle',
});
// Read the actual original label, never fabricate text for an empty input element.
function preferenceControl(id) {
  if (!['subtitle.autoEnableSubtitle', 'subtitle.disabledSubtitle'].includes(id)) return null;
  const input = document.getElementById(id);
  if (
    !input ||
    input.tagName !== 'INPUT' ||
    input.type !== 'checkbox' ||
    input.name !== id ||
    input.disabled ||
    !input.isConnected
  )
    return null;
  const labels = [...(input.labels ?? [])].filter((label) => label.isConnected);
  if (labels.length !== 1) return null;
  const label = labels[0];
  const selector =
    label.htmlFor === id
      ? 'label[for=' + JSON.stringify(id) + ']'
      : 'label:has(input[id=' + JSON.stringify(id) + '])';
  if (document.querySelectorAll(selector).length !== 1) return null;
  let text = label.textContent.trim();
  if (!text) {
    if (
      window.location.href !== 'aibrowse-translation-ui://client/options.html#subtitle' ||
      label.htmlFor !== id ||
      label.control !== input ||
      !label.contains(input) ||
      document.querySelectorAll('[id=' + JSON.stringify(id) + ']').length !== 1
    )
      return null;
    const nav = label.closest('div.nav');
    if (
      !nav ||
      !nav.isConnected ||
      nav.querySelectorAll('input[type="checkbox"]').length !== 1 ||
      nav.querySelectorAll(selector).length !== 1 ||
      !nav.contains(input)
    )
      return null;
    text = nav.textContent.trim();
  }
  if (!text) return null;
  return {
    id: input.id,
    name: input.name,
    checked: input.checked,
    text,
    selector,
  };
}
function observePreferences() {
  const ids = ['subtitle.autoEnableSubtitle', 'subtitle.disabledSubtitle'];
  const rows = [];
  let overflow = false;
  document.addEventListener(
    'change',
    (event) => {
      const node = event.target;
      if (!ids.includes(node?.id)) return;
      if (rows.length >= 16) {
        overflow = true;
        return;
      }
      rows.push({
        id: node.id,
        name: node.name,
        checked: node.checked,
        trusted: event.isTrusted,
        type: event.type,
      });
    },
    true,
  );
  window.__subtitlePreferenceObservation = () => ({ rows: rows.slice(), overflow });
}
module.exports = Object.freeze({
  ...base,
  qualificationScope: 'native-original-subtitle-preferences',
  ids,
  preferenceControl,
  observePreferences,
});
