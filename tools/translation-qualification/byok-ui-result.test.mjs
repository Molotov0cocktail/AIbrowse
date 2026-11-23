import { URL } from 'node:url';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateByokUi, requiredChecks } from './byok-ui-result.mjs';
import C from './byok-ui-contract.cjs';
function fixture() {
  const h = 'a'.repeat(64),
    value = { url: C.route, button: true, hasKey: true, secretEditors: 0 };
  const phases = ['initial', 'saved', 'reopened', 'deleted'];
  const samples = phases.map((phase, i) => ({
    phase,
    id: i < 2 ? 10 : 11,
    atMs: i + 1,
    value: { ...value, hasKey: i !== 3 },
  }));
  for (const [i, phase] of ['firstPartyBefore', 'firstPartySaved', 'firstPartyDeleted'].entries())
    samples.push({
      phase,
      value: {
        visible: true,
        empty: true,
        busy: false,
        url: 'http://127.0.0.1:9999/v1',
        model: 'fixture',
        notice: i === 1 ? '已保存' : i === 2 ? 'API Key 已删除' : '',
        hasKey: i !== 2,
      },
    });
  const steps = ['save', 'deleteKey', 'return', 'custom1'].map((phase, i) => ({
    phase,
    clickIndex: i,
  }));
  for (const phase of ['configureHidden', 'deleteEntryHidden', 'closeEntryHidden'])
    steps.push({ phase, hidden: true });
  const report = {
    completed: true,
    willQuit: true,
    error: null,
    checks: Object.fromEntries(requiredChecks.map((k) => [k, true])),
    clicks: Array.from({ length: 4 }, () => ({ actual: { trusted: true, expected: true } })),
    dialogs: [{ selectedResponse: 1 }],
    typedCalls: [],
    network: { provider: 0, denied: 0 },
    networkAdmission: {
      version: 1,
      sessions: 2,
      unsupportedRegistrations: 0,
      callbackFailures: 0,
      productionDenials: 0,
    },
    uiErrors: [],
    pageErrors: [],
    pausedErrors: [],
    uiErrorsOverflow: false,
    pageErrorsOverflow: false,
    byok: {
      qualificationScope: C.qualificationScope,
      elapsedMs: 100,
      input: { focused: true, inserted: true, trusted: true },
      samples,
      steps,
      reopened: { oldId: 10, newId: 11, oldDestroyed: true },
      closedReturn: { id: 11, destroyed: true, resurrected: false },
      credentialBefore: { sha256: h, bytes: 200, plaintext: false, providerPresent: true },
      credentialSaved: {
        sha256: 'b'.repeat(64),
        bytes: 200,
        plaintext: false,
        providerPresent: true,
      },
      credentialDeleted: {
        sha256: 'c'.repeat(64),
        bytes: 100,
        plaintext: false,
        providerPresent: false,
      },
      scans: phases.map((phase, i) => ({
        phase,
        optionsId: i < 2 ? 10 : 11,
        bytes: 100,
        sha256: h,
        fileLeak: false,
        files: [{ path: 'atomic-state-v1/manifest.json', sha256: h, bytes: 100, leak: false }],
        fileBytes: 100,
        originalLeak: false,
        pageLeak: false,
        reportLeak: false,
        logLeak: false,
        sentinel: 'https://aibrowse-translation.invalid/text',
        preferences: { service: 'custom' },
      })),
      nativeOpens: ['configure', 'deleteEntry', 'closeEntry'].map((phase) => ({
        phase,
        gatedFirstParty: true,
        id: 10,
        evidenceMode: 'native-delivery-plus-private-gate-effect',
        originalWorldClick: 'NOT OBSERVED',
        firstPartyBefore: { visible: false },
        firstPartyAfter: { visible: true },
        originalVisibleBefore: true,
        originalHiddenAfter: true,
        routeBefore: C.route,
        requests: [
          {
            method: 'byokOpen',
            returned: true,
            senderId: 10,
            frameUrl: C.route,
            mainFrame: true,
            ok: true,
            result: true,
            receivedAtMs: 3,
            returnedAtMs: 4,
          },
        ],
        before: { hitCurrent: true, same: true },
        events: ['mousemove', 'mousedown', 'mouseup'].map((type) => ({
          type,
          trusted: true,
          expected: true,
        })),
        sends: ['mouseMove', 'mouseDown', 'mouseUp'].map((type) => ({
          type,
          atMs: 0,
          returnedAtMs: 1,
          deliveredAtMs: 2,
          before: { ready: true },
          after: { ready: true },
        })),
      })),
      confirmation: 'harness-auto-response;非物理人工操作',
      dialogsBefore: 0,
      dialogsAfter: 1,
    },
  };
  const b = report.byok;
  b.mainId = 1;
  b.startedAtMs = 1000;
  b.elapsedMs = 2000;
  b.clicksStart = 0;
  b.optionOpenings = [
    { popupId: 20, optionsId: 10 },
    { popupId: 21, optionsId: 11 },
  ];
  const plan = [
    ['openOptions', 20, '.footer-link-btn'],
    ['services', 10, 'a[href="#services"]'],
    ['custom1', 10, '.translation-service-item'],
    ['configureHidden', 10],
    ['focusKey', 1, 'label.ai-settings-field:has(.ai-settings-key)'],
    ['save', 1, '.ai-settings-save'],
    ['return', 1, '.workspace-page-back'],
    ['openOptions', 21, '.footer-link-btn'],
    ['services', 11, 'a[href="#services"]'],
    ['custom1', 11, '.translation-service-item'],
    ['deleteEntryHidden', 11],
    ['deleteKey', 1, '.ai-settings-remove-key'],
    ['return', 1, '.workspace-page-back'],
    ['closeEntryHidden', 11],
    ['return', 1, '.workspace-page-back'],
  ];
  report.clicks = [];
  const sends = (start) =>
    ['mouseMove', 'mouseDown', 'mouseUp'].map((type, j) => ({
      type,
      atMs: start + j * 5,
      returnedAtMs: start + j * 5 + 1,
      deliveredAtMs: start + j * 5 + 3,
      eventCountBefore: j,
      before: { ready: true },
      after: { ready: true },
    }));
  b.steps = plan.map(([phase, id, selector], i) => {
    const start = 1000 + i * 100,
      step = { phase, id, atMs: i * 100 + 80 };
    if (!selector) return { ...step, hidden: true };
    const clickIndex = report.clicks.length;
    report.clicks.push({
      ownerId: id,
      selector,
      actual: { trusted: true, expected: true, receivedAtMs: start + 20 },
      sends: sends(start + 1),
    });
    return { ...step, selector, clickIndex, startedAtMs: start, finishedAtMs: start + 80 };
  });
  b.clicksEnd = report.clicks.length;
  b.nativeOpens.forEach((o, i) => {
    const index = [3, 10, 13][i],
      start = 1000 + (index - 1) * 100 + 81;
    o.id = i ? 11 : 10;
    o.startedAtMs = start;
    o.finishedAtMs = start + 40;
    o.point = { x: 2, y: 3 };
    o.sends = sends(start + 1);
    o.events = o.sends.map((send) => ({
      type: send.type.toLowerCase(),
      trusted: true,
      expected: true,
      clientX: 2,
      clientY: 3,
      receivedAtMs: send.atMs + 2,
    }));
    o.requests[0].senderId = o.id;
    o.requests[0].receivedAtMs = start + 14;
    o.requests[0].returnedAtMs = start + 16;
  });
  for (const c of [b.credentialBefore, b.credentialSaved, b.credentialDeleted])
    Object.assign(c, {
      encryptionAvailable: true,
      schemaValid: true,
      decryption: c.providerPresent ? 'matched' : 'not-applicable',
    });
  const oldSamples = Object.fromEntries(b.samples.map((row) => [row.phase, row]));
  const samplePositions = [
    ['initial', 10, 280.5],
    ['firstPartyBefore', 1, 390],
    ['firstPartySaved', 1, 590],
    ['saved', 10, 690],
    ['reopened', 11, 980.5],
    ['firstPartyDeleted', 1, 1190],
    ['deleted', 11, 1280.5],
  ];
  b.samples = samplePositions.map(([phase, id, atMs]) => ({ ...oldSamples[phase], id, atMs }));
  b.scans.forEach((row, i) => {
    row.atMs = [280.6, 691, 980.6, 1280.6][i];
  });
  report.byokRequests = report.byok.nativeOpens.flatMap((o, i) => {
    o.requestsStart = i;
    o.requestsEnd = i + 1;
    return o.requests;
  });
  return [
    report,
    { exitCode: 0, forced: false },
    true,
    { requests: 1, providerCalls: 0, realProviderCalls: 0, rejected: 0 },
  ];
}
test('完整结构正控可通过', () => assert.equal(evaluateByokUi(...fixture()), true));
for (const [name, mutate] of [
  [
    'duplicateRequest',
    (f) => f[0].byok.nativeOpens[0].requests.push(f[0].byok.nativeOpens[0].requests[0]),
  ],
  ['alreadyOpen', (f) => (f[0].byok.nativeOpens[0].firstPartyBefore.visible = true)],
  ['wrongSender', (f) => (f[0].byok.nativeOpens[0].requests[0].senderId = 99)],
  ['fileSecret', (f) => (f[0].byok.scans[0].fileLeak = true)],
  ['presence', (f) => (f[0].byok.samples.find((s) => s.phase === 'deleted').value.hasKey = true)],
  ['identity', (f) => (f[0].byok.reopened.newId = 10)],
  ['chronology', (f) => (f[0].byok.samples.find((s) => s.phase === 'reopened').atMs = 0)],
  ['editor', (f) => (f[0].byok.samples[0].value.secretEditors = 1)],
  ['secret', (f) => (f[0].byok.scans[1].originalLeak = true)],
  ['reportSecret', (f) => (f[0].byok.scans[1].reportLeak = true)],
  ['sentinel', (f) => (f[0].byok.scans[2].sentinel = 'https://evil.test')],
  ['prefs', (f) => (f[0].byok.scans[2].preferences = { service: 'other' })],
  ['dpapi', (f) => (f[0].byok.credentialSaved.plaintext = true)],
  ['noWrite', (f) => (f[0].byok.credentialSaved.sha256 = f[0].byok.credentialBefore.sha256)],
  ['notDeleted', (f) => (f[0].byok.credentialDeleted.providerPresent = true)],
  ['fakeInput', (f) => (f[0].byok.input.trusted = false)],
  ['fakeClick', (f) => (f[0].clicks[0].actual.trusted = false)],
  ['nativeDelivery', (f) => f[0].byok.nativeOpens[0].events.pop()],
  ['gate', (f) => (f[0].byok.nativeOpens[0].gatedFirstParty = false)],
  ['confirmation', (f) => (f[0].dialogs[0].selectedResponse = 0)],
  ['resurrection', (f) => (f[0].byok.closedReturn.resurrected = true)],
  ['timeout', (f) => (f[0].byok.elapsedMs = 180001)],
  ['provider', (f) => (f[3].providerCalls = 1)],
  ['network', (f) => (f[0].network.denied = 1)],
  ['errors', (f) => f[0].uiErrors.push('failure')],
  ['checkOnly', (f) => delete f[0].byok],
  ['stability', (f) => (f[2] = false)],
  ['forced', (f) => (f[1].forced = true)],
  ['empty', (f) => (f[0].byok.samples = [])],
])
  test('证据破坏拒绝:' + name, () => {
    const f = fixture();
    mutate(f);
    assert.equal(evaluateByokUi(...f), false);
  });

function credentialFixture({
  text = 'opaque-cipher',
  decoded = 'fixture-key',
  available = true,
} = {}) {
  const raw = {
    version: 2,
    providers: { 'openai-compatible': Buffer.from(text).toString('base64') },
    generations: { 'openai-compatible': '11111111-1111-4111-8111-111111111111' },
  };
  const bytes = Buffer.from(JSON.stringify(raw));
  let calls = 0;
  const stat = {
    isFile: () => true,
    isSymbolicLink: () => false,
    nlink: 1,
    size: bytes.length,
    dev: 1,
    ino: 2,
    mtimeMs: 1,
    ctimeMs: 1,
  };
  return {
    raw,
    bytes,
    fs: { lstatSync: () => stat, readFileSync: () => bytes },
    cipher: {
      isEncryptionAvailable: () => available,
      decryptString: () => {
        calls++;
        if (decoded instanceof Error) throw decoded;
        return decoded;
      },
    },
    calls: () => calls,
  };
}
test('实际reader将合成适配器的解密匹配限定为纯工具正控', () => {
  const f = credentialFixture();
  const r = C.readCredentialEvidence('synthetic', 'fixture-key', f.cipher, f.fs);
  assert.equal(r.decryption, 'matched');
  assert.equal(f.calls(), 1);
  assert(!JSON.stringify(r).includes('fixture-key'));
});
for (const [name, options] of [
  ['wrong-key', { decoded: 'other' }],
  ['fake-base64', { text: 'fixture-key', decoded: new Error('decrypt') }],
  ['decrypt-error', { decoded: new Error('decrypt') }],
  ['unavailable', { available: false }],
])
  test('实际reader拒绝:' + name, () => {
    const f = credentialFixture(options);
    assert.throws(() => C.readCredentialEvidence('synthetic', 'fixture-key', f.cipher, f.fs));
  });
test('deleted不尝试解密', () => {
  const f = credentialFixture();
  const bytes = Buffer.from(JSON.stringify({ version: 2, providers: {}, generations: {} }));
  f.fs.readFileSync = () => bytes;
  const st = f.fs.lstatSync();
  f.fs.lstatSync = () => ({ ...st, size: bytes.length });
  assert.equal(
    C.readCredentialEvidence('synthetic', null, f.cipher, f.fs).decryption,
    'not-applicable',
  );
  assert.equal(f.calls(), 0);
});
import fs from 'node:fs';
test('native场景固定绑定真实Electron safeStorage与三阶段预期Key', () => {
  const source = fs.readFileSync(new URL('./byok-ui-scenario.cjs', import.meta.url), 'utf8');
  assert.match(
    source,
    /const \{ app, BrowserWindow, webContents, safeStorage \} = require\('electron'\)/u,
  );
  assert.match(
    source,
    /C\.readCredentialEvidence\(path\.join\(profile, 'credentials\.json'\), expectedKey, safeStorage\)/u,
  );
  for (const call of ['credential(input.sentinel)', 'credential(secret)', 'credential(null)'])
    assert(source.includes(call));
});
for (const mode of ['schema', 'base64', 'generation', 'identity', 'link'])
  test('实际reader拒绝结构/身份:' + mode, () => {
    const f = credentialFixture();
    let raw = JSON.parse(JSON.stringify(f.raw));
    if (mode === 'schema') raw.extra = true;
    if (mode === 'base64') raw.providers['openai-compatible'] = 'YQ';
    if (mode === 'generation') raw.generations['openai-compatible'] = 'bad';
    const bytes = Buffer.from(JSON.stringify(raw));
    f.fs.readFileSync = () => bytes;
    let count = 0;
    const st = f.fs.lstatSync();
    f.fs.lstatSync = () => ({
      ...st,
      size: bytes.length,
      ino: mode === 'identity' ? ++count : 2,
      isSymbolicLink: () => mode === 'link',
    });
    assert.throws(() => C.readCredentialEvidence('synthetic', 'fixture-key', f.cipher, f.fs));
  });
