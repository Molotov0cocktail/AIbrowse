/* global require, module */
/* eslint-disable @typescript-eslint/no-require-imports */
const {
  EARLY_KEY,
  installSelectionObservation,
  observationOptions,
} = require('./selection-ui-delivery.cjs');
// Shared fixture literals; these are synthetic sentences, never user content.
const contract = {
  source: 'A green bicycle waits near the library.',
  held: 'Hold old synthetic sentence.',
  target: 'zh-CN',
  sourceId: 'selection-source',
  heldId: 'selection-held',
  blankId: 'selection-input-blank',
  iconHost: 'immersive-translate-selection-translation-button',
  iconSelector: '.imt-selection-translation-button',
  modalHost: 'immersive-translate-modal-selection-root',
  closeSelector: '.close-icon',
  resultSelector: '.selection-translation-result-text',
  settings: Object.freeze({
    'selectionTranslation.add': Object.freeze({
      enable: true,
      triggerMode: 'icon',
      triggerModeForIcon: 'click',
      enableAutoRead: false,
    }),
  }),
};
contract.fixture =
  '<script>(' +
  installSelectionObservation.toString() +
  ')(' +
  JSON.stringify(observationOptions(contract, EARLY_KEY, 'early', 'selection-fixture-early-v1')) +
  ')</script><p id="selection-input-blank">Native input qualification area.</p>' +
  '<p id="selection-source">A green bicycle waits near the library.</p>' +
  '<p id="selection-held">Hold old synthetic sentence.</p>' +
  '<style>#selection-source,#selection-held,#selection-input-blank{font:18px/1.8 sans-serif;white-space:nowrap;user-select:text;margin:40px 0}</style>';
module.exports = Object.freeze(contract);
