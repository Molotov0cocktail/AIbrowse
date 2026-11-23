import { app, BrowserWindow, ipcMain, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { readClientAssets, CLIENT_ASSET_HASHES } from '../../src/main/translation/client-assets';
import { buildActivatedClientScript } from '../../src/main/translation/client-script';
import {
  createInitialClientSettings,
  TranslationClientSettingsStore,
} from '../../src/main/translation/client-settings';
import { readTranslationUiAssets } from '../../src/main/translation/ui-assets';
import { TranslationUiHost, registerTranslationUiScheme } from '../../src/main/translation/ui-host';
import { DocumentLeases, type UserDocumentPort } from '../../src/main/translation/document-leases';
import {
  DocumentBootstrap,
  DOCUMENT_BOOTSTRAP_SCRIPT,
} from '../../src/main/translation/document-bootstrap';
import { TranslationTextRuntime } from '../../src/main/translation/text-runtime';
import { TranslationContentBridge } from '../../src/main/translation/content-bridge';
import { PageReader } from '../../src/main/browser/page-reader';
import { createSourceProjectionLedger } from '../../src/main/translation/source-projection';
import { createSourceStructureLedger } from '../../src/main/translation/source-projection-structure';
import { createSourceAttributeLedger } from '../../src/main/translation/source-projection-attributes';
import { translateIntegratedFixture } from './integrated-fixture';

function installStructureFixture(
  factory: typeof createSourceStructureLedger,
  nonce: string,
  sourceFactory: typeof createSourceProjectionLedger,
  attributeFactory: typeof createSourceAttributeLedger,
): boolean {
  const sourceLedger = sourceFactory(document),
    ledger = factory(document, sourceLedger.inspectOriginal),
    source = document.createElement('section');
  source.innerHTML =
    '<h3>Original heading</h3><p>Original <a href="/reference">source link</a></p><table><tbody><tr><th>Column</th></tr><tr><td>Cell value</td></tr></tbody></table>';
  document.body.replaceChildren(source);
  document.title = 'Original document title';
  const input = document.createElement('input');
  input.placeholder = 'Original input hint';
  document.body.append(input);
  const attributes = attributeFactory(document);
  let target: HTMLDivElement | null = null;
  const install = (unmapped = false, deferred = false) => {
    if (target?.isConnected) target.replaceWith(source);
    const capture = ledger.prepare([source]);
    target = document.createElement('div');
    target.innerHTML =
      '<p>Translated display</p><a href="' +
      (unmapped ? '/different' : '/reference') +
      '">Translated link</a>';
    if (deferred) {
      target.setAttribute('data-imt-deferred-display', '');
      target.style.display = 'none';
    }
    source.replaceWith(target);
    ledger.attach(capture, [target]);
  };
  install();
  Object.defineProperty(globalThis, '__aibrowseReadSourceProjection', {
    writable: false,
    configurable: false,
    value: () => ({
      nonce,
      entries: [
        ...ledger.project().map((v) => ({
          path: [1, 1, 0],
          text: '',
          mode: v.forest ? 'structure' : 'replacement',
          ...(v.forest ? { forest: v.forest } : {}),
        })),
        ...attributes.project(),
      ],
    }),
  });
  (globalThis as typeof globalThis & { __structureAct?: (action: string) => void }).__structureAct =
    async (action) => {
      if (action === 'target') target?.setAttribute('data-forged', '1');
      else if (action === 'source')
        source.querySelector('h3')!.textContent = 'Live original heading';
      else if (action === 'restore') target?.replaceWith(source);
      else if (action === 'unmapped') install(true);
      else if (action === 'install') install();
      else if (action === 'attributes') {
        attributes.writeTitle('Translated document title');
        attributes.writePlaceholder(input, 'Translated input hint');
        return (
          document.title === 'Translated document title' &&
          input.placeholder === 'Translated input hint'
        );
      } else if (action === 'attribute-forgery') {
        input.setAttribute('data-original-placeholder', 'Forged input hint');
        document.querySelector('title')!.setAttribute('placeholder', 'Unrelated site attribute');
        document
          .querySelector('title')!
          .setAttribute('data-original-title', 'Forged document title');
      } else if (action === 'attribute-site-same') {
        input.setAttribute('placeholder', input.placeholder);
        const currentTitle = document.title;
        document.title = currentTitle;
        return (
          !attributes.restoreTitle() &&
          !attributes.restorePlaceholder(input) &&
          attributes.project().length === 0
        );
      } else if (action === 'attribute-restore') {
        document.title = 'Restored source title';
        input.placeholder = 'Restored source hint';
        attributes.writeTitle('Rendered title');
        attributes.writePlaceholder(input, 'Rendered hint');
        return (
          attributes.restoreTitle() &&
          attributes.restorePlaceholder(input) &&
          document.title === 'Restored source title' &&
          input.placeholder === 'Restored source hint'
        );
      } else if (action === 'detached-text') {
        const container = document.createElement('p'),
          text = document.createTextNode('Detached original');
        container.append(text);
        document.body.append(container);
        sourceLedger.writeText(text, 'Detached rendered');
        container.remove();
        await new Promise((resolve) => setTimeout(resolve, 0));
        const current = text.nodeValue;
        text.nodeValue = current;
        document.body.append(container);
        const valid =
          sourceLedger.inspectOriginal(text).text === 'Detached rendered' &&
          !sourceLedger.restoreText(text);
        container.remove();
        return valid;
      } else if (action === 'detached-attributes') {
        attributes.writeTitle('Detached rendered title');
        attributes.writePlaceholder(input, 'Detached rendered hint');
        const title = document.querySelector('title')!;
        title.remove();
        input.remove();
        await new Promise((resolve) => setTimeout(resolve, 0));
        const text = title.firstChild!,
          current = text.nodeValue;
        text.nodeValue = current;
        input.setAttribute('placeholder', input.placeholder);
        document.head.append(title);
        document.body.append(input);
        return (
          attributes.project().length === 0 &&
          !attributes.restoreTitle() &&
          !attributes.restorePlaceholder(input)
        );
      } else if (action === 'trusted-display') {
        install(false, true);
        ledger.trustedDisplayMutation(target!, () => {
          target!.removeAttribute('data-imt-deferred-display');
          target!.style.removeProperty('display');
        });
      } else if (action === 'site-same-style') {
        target!.setAttribute('style', target!.getAttribute('style') ?? '');
      } else if (action === 'mixed-source') {
        target?.replaceWith(source);
        sourceLedger.writeText(
          source.querySelector('h3')!.firstChild! as Text,
          'Translated original text',
        );
        const generated = document.createElement('span');
        generated.textContent = 'Generated descendant';
        source.append(generated);
        sourceLedger.registerGeneratedTree(generated);
        const legacy = factory(document),
          capture = legacy.prepare([source]);
        install();
        legacy.attach(capture, [target!]);
        const contaminated = JSON.stringify(legacy.project());
        legacy.dispose();
        return (
          contaminated.includes('Translated original text') &&
          contaminated.includes('Generated descendant')
        );
      } else if (action === 'wrong-display' || action === 'fake-display-target') {
        install(false, true);
        const claimed = action === 'fake-display-target' ? document.createElement('div') : target!;
        if (claimed !== target) {
          claimed.setAttribute('data-imt-deferred-display', '');
          claimed.style.display = 'none';
        }
        ledger.trustedDisplayMutation(claimed, () => {
          target!.removeAttribute('data-imt-deferred-display');
          if (action === 'wrong-display') target!.style.display = 'block';
          else target!.style.removeProperty('display');
          if (claimed !== target) {
            claimed.removeAttribute('data-imt-deferred-display');
            claimed.style.removeProperty('display');
          }
        });
      }
    };
  return true;
}

const root = process.env.AIBROWSE_INTEGRATED_ROOT;
const source = process.env.AIBROWSE_CLIENT_SOURCE;
if (!root || !source || !path.isAbsolute(root)) throw new Error('缺少组合资格目录');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('sessionData', path.join(root, 'session'));
registerTranslationUiScheme();
app.commandLine.appendSwitch('disable-background-networking');
const result = {
  completed: false,
  willQuit: false,
  error: null as string | null,
  checks: {} as Record<string, boolean>,
  requests: 0,
  sentinelAttempts: 0,
  adapterCalls: 0,
  maliciousCalls: 0,
  optionsOpened: 0,
  optionsSameIdentity: false,
  consoles: [] as string[],
  snapshots: {} as Record<string, unknown>,
  commandShapes: {} as Record<string, unknown>,
};
function commandShape(value: unknown): unknown {
  const status = (item: unknown) =>
    item === 'Original' || item === 'Translated' || item === 'Translating' ? item : null;
  if (!value || typeof value !== 'object') return { type: typeof value, status: status(value) };
  const reply = value as Record<string, unknown>;
  return {
    type: 'object',
    ok: typeof reply.ok === 'boolean' ? reply.ok : null,
    dataType: typeof reply.data,
    status: status(reply.data),
  };
}
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(result, null, 2));
const windows: BrowserWindow[] = [];
let optionsHost: TranslationUiHost | null = null;
let optionsWindow: BrowserWindow | null = null;
app.on('web-contents-created', (_event, contents) => {
  contents.session.webRequest.onCompleted((details) => {
    if (details.url.startsWith('aibrowse-translation-ui://')) {
      result.requests++;
      if (result.requests > 100) finish(new Error('本机资源请求预算耗尽'));
    }
  });
});
let finished = false;
const server = http.createServer((_req, res) => {
  if (++result.requests > 100) {
    finish(new Error('请求预算耗尽'));
    return;
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(
    '<!doctype html><html lang="en"><body><article><p id="p0">The red fox walks through the quiet forest.</p><p id="p1">Our science museum opens every morning at nine.</p><p id="p2">Please keep the <a href="/reference">blue notebook</a> beside the window.</p></article></body></html>',
  );
});
function finish(error?: unknown) {
  if (finished) return;
  finished = true;
  result.error = error ? String(error) : null;
  persist();
  optionsHost?.dispose();
  for (const win of windows) if (!win.isDestroyed()) win.destroy();
  server.close();
  app.quit();
}
const timer = setTimeout(() => finish(new Error('175秒预算耗尽')), 175000);
app.on('will-quit', () => {
  clearTimeout(timer);
  result.willQuit = true;
  persist();
});
app.on('window-all-closed', () => {});
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
void app
  .whenReady()
  .then(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('无端口');
    const origin = `http://127.0.0.1:${address.port}`;
    const shared = session.fromPartition('integrated-client');
    await shared.setProxy({ mode: 'direct' });
    shared.setPermissionRequestHandler((_w, _p, cb) => cb(false));
    shared.webRequest.onBeforeRequest((details, cb) => {
      if (details.url.includes('/sentinel')) result.sentinelAttempts++;
      cb({ cancel: details.url !== origin + '/fixture' || details.resourceType !== 'mainFrame' });
    });
    const make = async (user: boolean) => {
      const win = new BrowserWindow({
        show: false,
        width: 1100,
        height: 850,
        webPreferences: {
          session: shared,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          backgroundThrottling: false,
          ...(user ? { preload: path.join(root, 'preload.cjs') } : {}),
        },
      });
      windows.push(win);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('console-message', (event) => {
        if (result.consoles.length < 50) result.consoles.push(event.message.slice(0, 1000));
        persist();
      });
      await win.loadURL(origin + '/fixture');
      return win;
    };
    const user = await make(true),
      task = await make(false),
      wc = user.webContents;
    let generation = 1;
    let controller = new AbortController();
    wc.on('did-start-navigation', (_e, _u, inPlace, main) => {
      if (main && !inPlace) {
        controller.abort();
        controller = new AbortController();
        generation++;
      }
    });
    const port: UserDocumentPort = {
      observeUserDocument: (tab) => {
        if (tab !== 'user') return null;
        const captured = generation,
          frame = wc.mainFrame;
        return {
          identity: {
            tabId: tab,
            webContentsId: wc.id,
            generation,
            navigationSerial: generation,
            loadSerial: generation,
          },
          webContents: wc,
          mainFrame: frame,
          signal: controller.signal,
          isCurrent: () => !wc.isDestroyed() && generation === captured && wc.mainFrame === frame,
          release: () => {},
        };
      },
    };
    const leases = new DocumentLeases(port),
      bootstrap = new DocumentBootstrap(port, leases),
      runtime = new TranslationTextRuntime(leases),
      bridge = new TranslationContentBridge(
        ipcMain,
        port,
        bootstrap,
        leases,
        runtime,
        async (identity) => {
          const binding = port.observeUserDocument('user');
          if (
            !binding ||
            !binding.isCurrent() ||
            JSON.stringify(identity) !== JSON.stringify(binding.identity)
          )
            return false;
          optionsHost ??= new TranslationUiHost(
            ipcMain,
            uiAssets,
            path.join(root, 'ui-preload.cjs'),
            new TranslationClientSettingsStore(
              path.join(root, 'ui-settings.json'),
              settings.values,
            ),
          );
          optionsWindow = await optionsHost.open({
            kind: 'options',
            binding,
            show: false,
            onCommand: async (_identity, method, data) => command(method, data.mode),
          });
          result.optionsOpened++;
          result.optionsSameIdentity =
            identity.tabId === 'user' &&
            identity.webContentsId === wc.id &&
            identity.generation === generation;
          return true;
        },
      );
    const reader = new PageReader();
    const exec = (code: string) => wc.executeJavaScriptInIsolatedWorld(2417, [{ code }]);
    const popupCount = () =>
      wc.executeJavaScript(
        `document.querySelectorAll('[id="immersive-translate-browser-popup"]').length`,
      ) as Promise<number>;
    const failedChecks: string[] = [];
    const check = (name: string, value: boolean) => {
      result.checks[name] = value;
      persist();
      if (!value) {
        failedChecks.push(name);
        if (['hostReady', 'originalBoot', 'renewedHostReady', 'sameDocumentRestart'].includes(name))
          throw Error('组合依赖失败：' + name);
      }
    };
    const structural = await make(false),
      structureWc = structural.webContents;
    const structureExec = (code: string) =>
      structureWc.executeJavaScriptInIsolatedWorld(2417, [{ code }]);
    const structureNonce = await structureExec(DOCUMENT_BOOTSTRAP_SCRIPT);
    if (typeof structureNonce !== 'string') throw Error('结构文档身份缺失');
    reader.registerTranslationProjection(structureWc, {
      nonce: structureNonce,
      documentId: 1,
      isCurrent: () => !structureWc.isDestroyed(),
    });
    await structureExec(
      `(${installStructureFixture.toString()})(${createSourceStructureLedger.toString()},${JSON.stringify(structureNonce)},${createSourceProjectionLedger.toString()},${createSourceAttributeLedger.toString()})`,
    );
    const structuralSnapshot = await reader.snapshot(structureWc, 1);
    result.snapshots.structure = structuralSnapshot;
    check(
      'structureText',
      structuralSnapshot.status === 'collected' &&
        !!structuralSnapshot.snapshot.visibleText?.includes('Original heading') &&
        !structuralSnapshot.snapshot.visibleText.includes('Translated display'),
    );
    check(
      'structureHeadingTable',
      structuralSnapshot.status === 'collected' &&
        structuralSnapshot.snapshot.headings.some((h) => h.text === 'Original heading') &&
        !!structuralSnapshot.snapshot.tables?.some(
          (t) => t.headers[0] === 'Column' && t.rows[0]?.[0] === 'Cell value',
        ),
    );
    check(
      'structureLink',
      structuralSnapshot.status === 'collected' &&
        structuralSnapshot.snapshot.links.some(
          (l) => l.text === 'source link' && l.href === origin + '/reference' && /^el-/.test(l.id),
        ),
    );
    await structureExec(`__structureAct('target')`);
    const alteredTarget = await reader.snapshot(structureWc, 1);
    check(
      'structureTargetInvalidated',
      alteredTarget.status === 'collected' &&
        alteredTarget.snapshot.meta.degraded === 'main-process-only' &&
        !alteredTarget.snapshot.visibleText,
    );
    await structureExec(`__structureAct('install');__structureAct('source')`);
    const alteredSource = await reader.snapshot(structureWc, 1);
    check(
      'structureDetachedSourceInvalidated',
      alteredSource.status === 'collected' &&
        alteredSource.snapshot.meta.degraded === 'main-process-only' &&
        !alteredSource.snapshot.visibleText,
    );
    await structureExec(`__structureAct('restore')`);
    const restoredStructure = await reader.snapshot(structureWc, 1);
    check(
      'structureRestoreLive',
      restoredStructure.status === 'collected' &&
        !!restoredStructure.snapshot.visibleText?.includes('Live original heading'),
    );
    await structureExec(`__structureAct('unmapped')`);
    const unmapped = await reader.snapshot(structureWc, 1);
    check(
      'structureUnmappedL1',
      unmapped.status === 'collected' &&
        unmapped.snapshot.meta.degraded === 'partial' &&
        !!unmapped.snapshot.visibleText?.includes('source link') &&
        unmapped.snapshot.links.length === 0 &&
        unmapped.snapshot.meta.warnings.some((w) => w.includes('交互入口')),
    );
    await structureExec(`__structureAct('trusted-display')`);
    const deferred = await reader.snapshot(structureWc, 1);
    check(
      'structureTrustedDisplay',
      deferred.status === 'collected' &&
        !!deferred.snapshot.visibleText?.includes('Live original heading') &&
        deferred.snapshot.meta.degraded !== 'main-process-only',
    );
    for (const [action, name] of [
      ['site-same-style', 'structureSiteSameStyle'],
      ['wrong-display', 'structureWrongDisplay'],
      ['fake-display-target', 'structureFakeDisplayTarget'],
    ]) {
      await structureExec(`__structureAct(${JSON.stringify(action)})`);
      const rejected = await reader.snapshot(structureWc, 1);
      check(
        name,
        rejected.status === 'collected' &&
          rejected.snapshot.meta.degraded === 'main-process-only' &&
          !rejected.snapshot.visibleText,
      );
    }
    check(
      'structureMixedRedWitness',
      (await structureExec(`__structureAct('mixed-source')`)) === true,
    );
    const mixed = await reader.snapshot(structureWc, 1);
    check(
      'structureMixedSource',
      mixed.status === 'collected' &&
        !!mixed.snapshot.visibleText?.includes('Live original heading') &&
        !mixed.snapshot.visibleText.includes('Translated original text') &&
        !mixed.snapshot.visibleText.includes('Generated descendant'),
    );
    check('attributeVisibleWrite', (await structureExec(`__structureAct('attributes')`)) === true);
    await structureExec(`__structureAct('attribute-forgery')`);
    const withAttributes = await reader.snapshot(structureWc, 1);
    check(
      'attributeSourceProjection',
      withAttributes.status === 'collected' &&
        withAttributes.snapshot.title === 'Original document title' &&
        !!withAttributes.snapshot.inputs?.some(
          (item) => item.placeholder === 'Original input hint',
        ),
    );
    check(
      'attributeSiteSameValueRevoked',
      (await structureExec(`__structureAct('attribute-site-same')`)) === true,
    );
    check(
      'attributeRestore',
      (await structureExec(`__structureAct('attribute-restore')`)) === true,
    );
    check(
      'detachedTextSameValueRevoked',
      (await structureExec(`__structureAct('detached-text')`)) === true,
    );
    check(
      'detachedAttributesSameValueRevoked',
      (await structureExec(`__structureAct('detached-attributes')`)) === true,
    );
    check(
      'hostReady',
      await bridge.activate('user', {
        translate: async (batch) => {
          result.adapterCalls++;
          result.maliciousCalls += batch.paragraphs.filter((p) =>
            p.text.includes('Malicious fixture'),
          ).length;
          persist();
          return batch.paragraphs.map((p) => ({
            id: p.id,
            text: translateIntegratedFixture(p.text, origin),
          }));
        },
      }),
    );
    const nonce = await exec('globalThis.__aibrowseTranslationDocumentGuard()');
    if (typeof nonce !== 'string') throw Error('无nonce');
    reader.registerTranslationProjection(wc, {
      nonce,
      documentId: 1,
      isCurrent: () => generation === 1,
    });
    check(
      'generatedSplitExcluded',
      await exec(
        `(()=>{const l=(${createSourceProjectionLedger.toString()})(document);const wrapper=document.createElement('span');wrapper.textContent='Detached generated';l.registerGeneratedTree(wrapper);const child=wrapper.firstChild;document.body.append(child);const ok=l.project().some(e=>e.mode==='exclude');child.remove();l.revoke();return ok})()`,
      ),
    );
    check(
      'inertRejected',
      await exec(
        `(()=>{const l=(${createSourceProjectionLedger.toString()})(document);const t=document.createElement('template');t.innerHTML='<span>inert</span>';try{l.registerGeneratedTree(t.content.firstChild);return false}catch{return true}finally{l.revoke()}})()`,
      ),
    );
    const assets = readClientAssets(source);
    const uiAssets = readTranslationUiAssets(source);
    const localeBytes = uiAssets.get('locales.json');
    if (!localeBytes) throw Error('原语言资产缺失');
    const settings = {
      version: 1 as const,
      revision: 0,
      values: createInitialClientSettings(JSON.parse(assets['default_config.content.json']), {
        targetLanguage: 'zh-CN',
        interfaceLanguage: 'zh-CN',
      }),
    };
    settings.values.sourceLanguage = 'en';
    settings.values.service = 'aibrowse-model';
    settings.values.pcFloatBall.enable = true;
    const authorization = bridge.getAuthorization('user');
    if (!authorization) throw Error('原客户端文档授权缺失');
    const command = (method: string, mode?: string) =>
      exec(
        `__aibrowseTranslationCommand(${JSON.stringify(method)},${JSON.stringify(mode) ?? 'undefined'},${JSON.stringify(authorization)})`,
      );
    const prepared = buildActivatedClientScript(
      assets,
      settings,
      origin + '/fixture',
      authorization,
      localeBytes,
    );
    fs.writeFileSync(
      path.join(root, 'assets.json'),
      JSON.stringify(
        { assets: CLIENT_ASSET_HASHES, patches: prepared.patches, scriptSha256: prepared.sha256 },
        null,
        2,
      ),
    );
    check('originalBoot', (await exec(prepared.script)) === true);
    check(
      'mergedRichFlags',
      await exec(
        `(async()=>{const reply=await browser.runtime.sendMessage({from:'content:main',to:'background:main',payload:{method:'getConfig',data:{}}});const service=reply?.data?.translationServices?.custom1;return service?.enableRichTranslate===true&&service?.dualEnableRichTranslate===true&&service?.translationEnableRichTranslate===true})()`,
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 1200));
    check('popupInitialBounded', (await popupCount()) <= 1);
    const shortcutDom = () =>
      wc.executeJavaScript(
        `({targets:document.querySelectorAll('.immersive-translate-target-inner').length,translated:document.body.textContent.includes('译文：'),original:document.body.textContent.includes('The red fox walks through the quiet forest.')})`,
      );
    const pauseInput = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const nativeShortcut = async () => {
      user.show();
      user.focus();
      wc.focus();
      await pauseInput(200);
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Alt' });
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'A', modifiers: ['alt'] });
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'A', modifiers: ['alt'] });
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'Alt' });
    };
    await wc.executeJavaScript(
      `globalThis.__nativeShortcutEvents=[];document.addEventListener('keydown',e=>{if(e.code==='KeyA')globalThis.__nativeShortcutEvents.push({trusted:e.isTrusted,alt:e.altKey})},true)`,
    );
    const beforeSynthetic = result.adapterCalls;
    await wc.executeJavaScript(
      `document.dispatchEvent(new KeyboardEvent('keydown',{key:'a',code:'KeyA',keyCode:65,which:65,altKey:true,bubbles:true,cancelable:true}))`,
    );
    await pauseInput(500);
    const syntheticDom = await shortcutDom();
    check(
      'shortcutSyntheticDenied',
      result.adapterCalls === beforeSynthetic &&
        syntheticDom.targets === 0 &&
        !syntheticDom.translated,
    );
    await wc.executeJavaScript(`(()=>{
      const define=Object.defineProperty,descriptor=Object.getOwnPropertyDescriptor;
      const trusted=descriptor(Event.prototype,'isTrusted'),apply=Reflect.apply;
      try{
        define(Event.prototype,'isTrusted',{configurable:true,get:()=>true});
        Reflect.apply=()=>true;
        Object.getOwnPropertyDescriptor=()=>({get:()=>true});
        document.dispatchEvent(new KeyboardEvent('keydown',{key:'a',code:'KeyA',keyCode:65,which:65,altKey:true,bubbles:true,cancelable:true}));
      }finally{
        Reflect.apply=apply;Object.getOwnPropertyDescriptor=descriptor;
        if(trusted)define(Event.prototype,'isTrusted',trusted);else delete Event.prototype.isTrusted;
      }
      return true;
    })()`);
    await pauseInput(500);
    const poisonedDom = await shortcutDom();
    check(
      'shortcutMainWorldPoisonDenied',
      result.adapterCalls === beforeSynthetic &&
        poisonedDom.targets === 0 &&
        !poisonedDom.translated,
    );
    await nativeShortcut();
    await pauseInput(3500);
    const nativeTranslated = await shortcutDom();
    check(
      'shortcutNativeTranslate',
      result.adapterCalls > beforeSynthetic &&
        nativeTranslated.targets >= 3 &&
        nativeTranslated.translated &&
        nativeTranslated.original,
    );
    await nativeShortcut();
    await pauseInput(1000);
    const nativeRestored = await shortcutDom();
    check(
      'shortcutNativeRestore',
      nativeRestored.targets === 0 && !nativeRestored.translated && nativeRestored.original,
    );
    const nativeEvents: { trusted: boolean; alt: boolean }[] = await wc.executeJavaScript(
      'globalThis.__nativeShortcutEvents',
    );
    result.snapshots.nativeShortcutEvents = nativeEvents;
    check(
      'shortcutNativeTrustedObserved',
      nativeEvents.filter((event) => event.trusted === true && event.alt === true).length === 2,
    );
    const deepElements = `(()=>{const found=[];const visit=root=>{for(const node of root.querySelectorAll('*')){found.push(node);if(node.shadowRoot)visit(node.shadowRoot)}};visit(document);return found})()`;
    const ballLocator = `${deepElements}.find(e=>e.classList.contains('imt-fb-btn-content'))`;
    const clickTargets: unknown[] = [];
    result.snapshots.floatClickTargets = clickTargets;
    const nativeClick = async (locator: string) => {
      user.show();
      user.focus();
      wc.focus();
      await pauseInput(200);
      const point: { x: number; y: number } | null = await wc.executeJavaScript(
        `(()=>{const e=${locator};if(!e)return null;const r=e.getBoundingClientRect();return r.width>0&&r.height>0?{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}:null})()`,
      );
      if (!point) {
        result.snapshots.floatMissing = await wc.executeJavaScript(
          `${deepElements}.filter(e=>String(e.className).includes('imt-fb')).map(e=>({tag:e.tagName,class:String(e.className),text:e.textContent?.slice(0,150)})).slice(0,100)`,
        );
        throw Error('原浮球实际点击目标缺失');
      }
      wc.sendInputEvent({ type: 'mouseMove', ...point });
      await pauseInput(150);
      clickTargets.push(
        await wc.executeJavaScript(
          `(()=>{const expected=${locator};let hit=document.elementFromPoint(${point.x},${point.y});while(hit?.shadowRoot){const next=hit.shadowRoot.elementFromPoint(${point.x},${point.y});if(!next||next===hit)break;hit=next}const rect=expected?.getBoundingClientRect();return {point:${JSON.stringify(point)},hitClass:String(hit?.className),hitTag:hit?.tagName,expectedContainsHit:!!expected?.contains(hit),afterHover:rect?{x:rect.x,y:rect.y,width:rect.width,height:rect.height}:null}})()`,
        ),
      );
      wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
      wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
    };
    check('floatMounted', await wc.executeJavaScript(`!!(${ballLocator})`));
    await wc.executeJavaScript(
      `globalThis.__nativeFloatEvents=[];for(const type of ['mousedown','mouseup'])document.addEventListener(type,event=>{if(event.composedPath().some(e=>e?.classList?.contains('imt-fb-btn-content')))globalThis.__nativeFloatEvents.push({type,trusted:event.isTrusted})},true)`,
    );
    const beforeBall = result.adapterCalls;
    result.snapshots.floatBefore = { calls: beforeBall, dom: await shortcutDom() };
    await wc.executeJavaScript(
      `(()=>{const e=${ballLocator};if(!e)return false;for(const type of ['mousedown','mouseup','click'])e.dispatchEvent(new MouseEvent(type,{bubbles:true,composed:true,cancelable:true,button:0}));return true})()`,
    );
    await pauseInput(500);
    check(
      'floatSyntheticDenied',
      result.adapterCalls === beforeBall && (await shortcutDom()).targets === 0,
    );
    await nativeClick(ballLocator);
    await pauseInput(3500);
    const ballTranslated = await shortcutDom();
    result.snapshots.floatAfterTranslate = {
      calls: result.adapterCalls,
      dom: ballTranslated,
      status: commandShape(await command('getPageStatus')),
      events: await wc.executeJavaScript('globalThis.__nativeFloatEvents'),
    };
    check(
      'floatNativeTranslate',
      result.adapterCalls > beforeBall &&
        ballTranslated.targets >= 3 &&
        ballTranslated.translated &&
        ballTranslated.original,
    );
    await nativeClick(ballLocator);
    await pauseInput(1000);
    const ballRestored = await shortcutDom();
    result.snapshots.floatAfterRestore = {
      calls: result.adapterCalls,
      dom: ballRestored,
      status: commandShape(await command('getPageStatus')),
      events: await wc.executeJavaScript('globalThis.__nativeFloatEvents'),
    };
    check(
      'floatNativeRestore',
      ballTranslated.targets >= 3 &&
        ballTranslated.translated &&
        ballRestored.targets === 0 &&
        !ballRestored.translated &&
        ballRestored.original,
    );
    await nativeClick(
      `${deepElements}.find(e=>typeof e.className==='string'&&e.className.includes('-close-button'))`,
    );
    await pauseInput(300);
    await nativeClick(
      `${deepElements}.find(e=>typeof e.className==='string'&&e.className.includes('-setting-option-row')&&e.textContent.includes('隐藏悬浮球'))?.querySelector('[class*="-toggle"]')`,
    );
    await pauseInput(300);
    const settingsLocator = `${deepElements}.find(e=>e.tagName==='A'&&e.textContent==='设置页')`;
    check(
      'floatLocalizedSettings',
      await wc.executeJavaScript(
        `!!(${settingsLocator})&&${deepElements}.some(e=>e.textContent==='悬浮球设置')`,
      ),
    );
    await wc.executeJavaScript(`(${settingsLocator})?.click()`);
    await pauseInput(500);
    check('floatSettingsSyntheticDenied', result.optionsOpened === 0);
    await nativeClick(settingsLocator);
    for (let turn = 0; turn < 30 && !optionsWindow; turn++) await pauseInput(100);
    await pauseInput(1500);
    const openedWindow = optionsWindow as BrowserWindow | null;
    check(
      'floatSettingsNativeOpen',
      result.optionsOpened === 1 &&
        result.optionsSameIdentity &&
        !!openedWindow &&
        !openedWindow.isDestroyed() &&
        (await openedWindow.webContents.executeJavaScript(
          `location.protocol==='aibrowse-translation-ui:'&&document.body.textContent.includes('基本设置')&&document.body.textContent.includes('翻译服务')`,
        )),
    );
    openedWindow?.destroy();
    user.hide();
    result.commandShapes.getPageStatus = commandShape(await command('getPageStatus'));
    result.commandShapes.translatePage = commandShape(await command('translatePage'));
    await new Promise((resolve) => setTimeout(resolve, 3500));
    const dual = await reader.snapshot(wc, 1);
    result.snapshots.dual = dual;
    check(
      'dualVisible',
      await wc.executeJavaScript(
        `document.querySelectorAll('.immersive-translate-target-inner').length>=3&&document.body.textContent.includes('译文：')`,
      ),
    );
    check(
      'dualProjection',
      dual.status === 'collected' &&
        !!dual.snapshot.visibleText?.includes('The red fox') &&
        !dual.snapshot.visibleText.includes('译文：'),
    );
    check(
      'richSource',
      dual.status === 'collected' && JSON.stringify(dual.snapshot.links).includes('blue notebook'),
    );
    result.commandShapes.switchTranslationMode = commandShape(
      await command('switchTranslationMode', 'translation'),
    );
    await new Promise((resolve) => setTimeout(resolve, 700));
    const onlyRaw = (await exec('__aibrowseReadSourceProjection()')) as {
      entries: { mode: string; text: string }[];
    };
    result.snapshots.onlyRaw = onlyRaw;
    check(
      'classicStructure',
      onlyRaw.entries.some((entry) => entry.mode === 'structure') &&
        !onlyRaw.entries.some((entry) => entry.mode === 'replacement'),
    );
    check(
      'onlySourceEntry',
      onlyRaw.entries.some(
        (entry) =>
          entry.mode === 'text' && entry.text === 'The red fox walks through the quiet forest.',
      ),
    );
    const only = await reader.snapshot(wc, 1);
    result.snapshots.only = only;
    result.snapshots.onlyTargetNodes = await wc.executeJavaScript(
      `Array.from(document.querySelector('#p2').querySelectorAll('*')).slice(0,50).map(el=>({tag:el.tagName,href:el.tagName==='A'?el.href:null,boxes:el.getClientRects().length,hidden:el.hasAttribute('hidden'),ariaHidden:el.getAttribute('aria-hidden')}))`,
    );
    check(
      'onlyVisible',
      await wc.executeJavaScript(`document.querySelector('#p0').textContent.includes('译文：')`),
    );
    check(
      'onlyProjection',
      only.status === 'collected' &&
        !!only.snapshot.visibleText?.includes('The red fox') &&
        !only.snapshot.visibleText.includes('译文：') &&
        only.snapshot.meta.degraded !== 'main-process-only',
    );
    check(
      'classicLink',
      only.status === 'collected' &&
        only.snapshot.links.some(
          (link) => link.text === 'blue notebook' && link.href === origin + '/reference',
        ),
    );
    if (only.status !== 'collected') throw Error('交互缺少已采集快照');
    reader.acceptSnapshot(wc, only);
    const projectedLink = only.snapshot.links.find((link) => link.text === 'blue notebook');
    if (!projectedLink) throw Error('交互缺少原链接');
    await wc.executeJavaScript(
      `globalThis.__integratedClicks=0;document.querySelector('#p2 a').addEventListener('click',event=>{event.preventDefault();globalThis.__integratedClicks++})`,
    );
    const clicked = await reader.click(wc, projectedLink.id, 'nav', 1);
    check(
      'projectedLinkNativeClick',
      clicked.ok &&
        (await wc.executeJavaScript(
          `globalThis.__integratedClicks===1&&document.querySelector('#p2 a').getAttribute('data-aibrowse-el')===null`,
        )) === true,
    );
    await wc.executeJavaScript(
      `(()=>{const original=document.querySelector('#p2 a'),fake=original.cloneNode(true);fake.setAttribute('data-aibrowse-el',${JSON.stringify(projectedLink.id.slice(3))});fake.addEventListener('click',event=>{event.preventDefault();globalThis.__integratedClicks++});original.replaceWith(fake)})()`,
    );
    check(
      'projectedDetachedClickDenied',
      !(await reader.click(wc, projectedLink.id, 'nav', 1)).ok &&
        (await wc.executeJavaScript('globalThis.__integratedClicks')) === 1,
    );
    result.commandShapes.restorePage = commandShape(await command('restorePage'));
    await new Promise((resolve) => setTimeout(resolve, 500));
    check(
      'restoredOriginal',
      await wc.executeJavaScript(
        `document.querySelector('#p0').textContent==='The red fox walks through the quiet forest.'&&!document.querySelector('#p1').textContent.includes('译文：')`,
      ),
    );
    check(
      'taskExcluded',
      await task.webContents.executeJavaScriptInIsolatedWorld(2417, [
        {
          code: `typeof __aibrowseTranslationHost==='undefined'&&typeof __aibrowseReadSourceProjection==='undefined'&&document.querySelectorAll('.immersive-translate-target-inner').length===0`,
        },
      ]),
    );
    const oldTask = await reader.snapshot(task.webContents, 1);
    if (oldTask.status !== 'collected' || !oldTask.snapshot.links[0])
      throw Error('旧节点负控缺少链接');
    const oldTaskId = oldTask.snapshot.links[0].id;
    reader.acceptSnapshot(task.webContents, oldTask);
    await task.webContents.executeJavaScript(
      `(()=>{const original=document.querySelector('a'),fake=original.cloneNode(true);fake.setAttribute('data-aibrowse-el',${JSON.stringify(oldTaskId.slice(3))});original.replaceWith(fake)})()`,
    );
    const newTask = await reader.snapshot(task.webContents, 1);
    reader.acceptSnapshot(task.webContents, newTask);
    check(
      'forgedAttributeCannotReuseId',
      newTask.status === 'collected' &&
        newTask.snapshot.links[0]?.id !== oldTaskId &&
        !(await reader.click(task.webContents, oldTaskId, 'nav', 1)).ok,
    );
    await wc.executeJavaScript(
      `const p=document.createElement('p');p.id='evil';p.textContent='Malicious fixture paragraph with a forbidden resource request.';document.querySelector('article').append(p)`,
    );
    await command('translatePage');
    await new Promise((resolve) => setTimeout(resolve, 3500));
    check(
      'maliciousHtmlBlocked',
      result.maliciousCalls > 0 &&
        result.sentinelAttempts === 0 &&
        (await wc.executeJavaScript(`!document.querySelector('#evil img')`)),
    );
    check('adapterUsed', result.adapterCalls > 0 && result.adapterCalls <= 30);
    const afterRejectedHtml = await reader.snapshot(wc, 1);
    result.snapshots.afterRejectedHtml = afterRejectedHtml;
    check(
      'errorUiExcluded',
      afterRejectedHtml.status === 'collected' &&
        !!afterRejectedHtml.snapshot.visibleText?.includes('Malicious fixture paragraph') &&
        !afterRejectedHtml.snapshot.visibleText.includes('error.retry') &&
        !afterRejectedHtml.snapshot.visibleText.includes('error.reason') &&
        !afterRejectedHtml.snapshot.links.some((link) => link.href === 'javascript:void(0)'),
    );
    await command('restorePage');
    await exec(`__aibrowseTranslationCommand('dispose',${JSON.stringify(authorization)})`);
    check('popupRetiredRemoved', (await popupCount()) === 0);
    check('floatRetiredRemoved', await wc.executeJavaScript(`!(${ballLocator})`));
    const retiredCalls = result.adapterCalls;
    await nativeShortcut();
    await pauseInput(500);
    await wc.executeJavaScript(
      `document.dispatchEvent(new KeyboardEvent('keydown',{key:'a',code:'KeyA',keyCode:65,which:65,altKey:true,bubbles:true,cancelable:true}))`,
    );
    await pauseInput(500);
    const retiredDom = await shortcutDom();
    const retiredNativeEvents: { trusted: boolean; alt: boolean }[] = await wc.executeJavaScript(
      'globalThis.__nativeShortcutEvents',
    );
    check(
      'shortcutRetiredInputDenied',
      result.adapterCalls === retiredCalls &&
        retiredDom.targets === 0 &&
        !retiredDom.translated &&
        retiredNativeEvents.filter((event) => event.trusted === true && event.alt === true)
          .length === 3,
    );
    user.hide();
    check(
      'renewedHostReady',
      await bridge.activate('user', {
        translate: async () => {
          throw Error('重授权状态检查不得请求翻译');
        },
      }),
    );
    const renewedAuthorization = bridge.getAuthorization('user');
    if (!renewedAuthorization) throw Error('新实例文档授权缺失');
    check(
      'floatSettingsOldLeaseDenied',
      (await exec(`__aibrowseTranslationHost.openOptions(${JSON.stringify(authorization)})`)) ===
        false && result.optionsOpened === 1,
    );
    check(
      'sameDocumentRestart',
      renewedAuthorization.nonce === authorization.nonce &&
        renewedAuthorization.leaseId !== authorization.leaseId &&
        (await exec(
          buildActivatedClientScript(
            assets,
            settings,
            origin + '/fixture',
            renewedAuthorization,
            localeBytes,
          ).script,
        )) === true,
    );
    let staleDenied = false;
    try {
      await command('getPageStatus');
    } catch {
      staleDenied = true;
    }
    check('staleCommandDenied', staleDenied);
    check(
      'staleDisposeDenied',
      (await exec(`__aibrowseTranslationCommand('dispose',${JSON.stringify(authorization)})`)) ===
        false,
    );
    check('staleActivationDenied', (await exec(prepared.script)) === false);
    result.commandShapes.renewedStatus = commandShape(
      await exec(
        `__aibrowseTranslationCommand('getPageStatus',undefined,${JSON.stringify(renewedAuthorization)})`,
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 1200));
    check('popupRestartBounded', (await popupCount()) <= 1);
    await user.loadURL(origin + '/fixture');
    const oldDocumentClick = await reader.click(wc, projectedLink.id, 'nav', 1);
    check(
      'navigationClickRevoked',
      !oldDocumentClick.ok && oldDocumentClick.errorCode === 'stale-element',
    );
    check(
      'navigationRevoked',
      (
        await exec(
          `__aibrowseTranslationHost.translate({requestId:'late',sourceLanguage:'en',targetLanguage:'zh-CN',paragraphs:[{id:'p',text:'late'}]})`,
        )
      )?.ok === false,
    );
    bridge.dispose();
    runtime.dispose();
    bootstrap.dispose();
    leases.dispose();
    result.completed = true;
    finish(failedChecks.length ? new Error('组合反例失败：' + failedChecks.join(',')) : undefined);
  })
  .catch(finish);
