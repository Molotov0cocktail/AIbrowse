/* global require */
/* eslint-disable @typescript-eslint/no-require-imports */
/* global module, document, window */
const qualificationScope = 'original-custom1-firstparty-byok-v1';
const route = 'aibrowse-translation-ui://client/options.html#services/custom1';
function readOriginal() {
  const button = document.getElementById('aibrowse-byok-configure');
  const text = button?.parentElement?.textContent ?? '';
  return {
    url: window.location.href,
    button: !!button && button.tagName === 'BUTTON' && button.isConnected,
    hasKey: text.includes('密钥已配置') ? true : text.includes('尚未配置') ? false : null,
    secretEditors: document.querySelectorAll('input[type="password"]').length,
  };
}
function readFirstParty() {
  const key = document.querySelector('.ai-settings-key');
  return {
    visible: !!key && key.getBoundingClientRect().width > 0,
    empty: !!key && key.value === '',
    busy: key?.disabled ?? null,
    hasKey: document.querySelector('.ai-settings-haskey')?.classList.contains('saved') ?? false,
    notice: document.querySelector('.ai-settings-notice')?.textContent ?? '',
    url: document.querySelector('.ai-settings-baseurl')?.value ?? null,
    model: document.querySelector('.ai-settings-model')?.value ?? null,
  };
}
// No secret is serialized into this function or passed to the original JS world.
async function readOriginalProjection() {
  const config = await window.browser.runtime.sendMessage({
    payload: { method: 'getUserConfig', data: {} },
  });
  const storage = await window.browser.storage.local.get('fullLocalUserConfig');
  return {
    dom: document.body.innerHTML,
    inputs: Array.from(document.querySelectorAll('input,textarea'), (node) => node.value),
    config,
    storage,
  };
}
module.exports = {
  qualificationScope,
  route,
  readOriginal,
  readFirstParty,
  readOriginalProjection,
};

// Only called inside the synthetic native main process. Decoded plaintext never leaves this function.
function readCredentialEvidence(file, expectedKey, safeStorage, fs = require('node:fs')) {
  const { Buffer } = require('node:buffer');
  const { createHash } = require('node:crypto');
  try {
    if (expectedKey !== null && (typeof expectedKey !== 'string' || !expectedKey)) throw Error();
    if (safeStorage.isEncryptionAvailable() !== true) throw Error();
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 1048576)
      throw Error();
    const bytes = fs.readFileSync(file),
      after = fs.lstatSync(file);
    if (
      !after.isFile() ||
      after.isSymbolicLink() ||
      after.nlink !== 1 ||
      ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].some((key) => before[key] !== after[key]) ||
      bytes.length !== before.size
    )
      throw Error();
    const data = JSON.parse(bytes.toString('utf8'));
    const keys = (value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.keys(value).sort()
        : null;
    if (
      JSON.stringify(keys(data)) !== JSON.stringify(['generations', 'providers', 'version']) ||
      data.version !== 2
    )
      throw Error();
    const providers = keys(data.providers),
      generations = keys(data.generations);
    const wanted = expectedKey === null ? [] : ['openai-compatible'];
    if (
      JSON.stringify(providers) !== JSON.stringify(wanted) ||
      JSON.stringify(generations) !== JSON.stringify(wanted)
    )
      throw Error();
    if (expectedKey !== null) {
      const cipher = data.providers['openai-compatible'];
      if (
        typeof cipher !== 'string' ||
        cipher.length === 0 ||
        cipher.length > 131072 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(cipher) ||
        Buffer.from(cipher, 'base64').toString('base64') !== cipher ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(
          data.generations['openai-compatible'],
        )
      )
        throw Error();
      if (
        bytes.includes(Buffer.from(expectedKey)) ||
        safeStorage.decryptString(Buffer.from(cipher, 'base64')) !== expectedKey
      )
        throw Error();
    }
    return {
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
      plaintext: false,
      providerPresent: expectedKey !== null,
      encryptionAvailable: true,
      schemaValid: true,
      decryption: expectedKey === null ? 'not-applicable' : 'matched',
    };
  } catch {
    throw Error('合成凭据DPAPI与身份校验失败');
  }
}
module.exports.readCredentialEvidence = readCredentialEvidence;
