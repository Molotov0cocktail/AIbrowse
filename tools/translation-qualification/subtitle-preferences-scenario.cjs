/* global require, module */
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const C = require('./subtitle-preferences-contract.cjs');
const { readAtomicSettings } = require('./input-ui-diagnostic.cjs');

module.exports = async function runSubtitlePreferences({
  page,
  win,
  tab,
  popupView,
  popup,
  report,
  check,
  until,
  delay,
  invoke,
  click,
  capture,
  observeTutorialImages,
  persist,
  live,
  root,
  input,
}) {
  if (input.subtitleStage !== 'preferences' || input.subtitleExplicitCapabilitySetup !== false)
    throw Error('原字幕偏好场不得启用隐藏设置');
  const started = performance.now();
  const out = (report.subtitlePreferences = {
    qualificationScope: C.qualificationScope,
    explicitCapabilitySetup: false,
    samples: [],
    saves: [],
    surfaces: [],
    sourceSnapshots: [],
  });
  const guard = () => {
    if (performance.now() - started > 180000 || live().requests > 100 || live().providerCalls > 20)
      throw Error('原字幕偏好场超出预算');
  };
  const read = () => {
    guard();
    return page.executeJavaScript('(' + C.readPageState.toString() + ')()');
  };
  const settings = () => readAtomicSettings(path.join(root, 'profile', 'translation'));
  const counts = () => ({
    typed: report.typedCalls.length,
    provider: live().providerCalls,
    begins: report.subtitleBegins.length,
  });
  const installs = () =>
    report.nativeScripts.filter(
      (row) =>
        row.pageId === page.id &&
        row.phase === 'install' &&
        row.returned === true &&
        row.result === true,
    );
  const sample = async (phase) => {
    const row = { phase, value: await read(), counts: counts() };
    out.samples.push(row);
    persist();
    return row;
  };
  const { BrowserWindow, webContents } = require('electron');
  const close = async (wc) => {
    if (wc.isDestroyed()) return;
    const pageId = wc.id;
    const owner = BrowserWindow.fromWebContents(wc);
    const child = win.contentView.children.find((entry) => entry.webContents === wc);
    if (owner && owner !== win) owner.destroy();
    else if (child) wc.close({ waitForBeforeUnload: false });
    else throw Error('原设置表面身份不明');
    await until(
      '原设置表面实际销毁',
      () =>
        wc.isDestroyed() &&
        (!owner || owner === win || owner.isDestroyed()) &&
        (!child || !win.contentView.children.includes(child) || !child.getVisible()),
      3000,
    );
    out.surfaces.push({ pageId, destroyed: wc.isDestroyed() });
    win.focus();
    page.focus();
    persist();
  };
  const nativeClick = async (wc, selector) => {
    const text = await until(
      '实际非空控件文字',
      () =>
        wc.executeJavaScript(
          '(()=>{let x=[...document.querySelectorAll(' +
            JSON.stringify(selector) +
            ')];' +
            (selector === '.footer-link-btn'
              ? 'x=x.filter(node=>node.textContent.trim()==="设置");'
              : '') +
            'return x.length===1?x[0].textContent.trim():null})()',
        ),
      5000,
    );
    if (typeof text !== 'string' || !text.length) throw Error('实际控件文字缺失');
    await click(wc, text, selector);
  };
  let firstPopup = popupView;
  const open = async () => {
    const panel = firstPopup ?? (await popup());
    firstPopup = null;
    await nativeClick(panel, '.footer-link-btn');
    const options = await until(
      '原字幕设置窗口',
      () =>
        webContents
          .getAllWebContents()
          .find(
            (wc) =>
              wc.getURL().startsWith('aibrowse-translation-ui://client/options.html') &&
              !wc.isLoading(),
          ),
      8000,
    );
    if (!panel.isDestroyed()) await close(panel);
    await nativeClick(options, 'a[href="#subtitle"]');
    if (out.saves.length === 0 && observeTutorialImages) await observeTutorialImages(options);
    await until(
      '原双checkbox',
      async () => (await control(options, 'auto')) && (await control(options, 'disabled')),
      5000,
    );
    await options.executeJavaScript('(' + C.observePreferences.toString() + ')()');
    return options;
  };
  const control = (wc, key) =>
    wc.executeJavaScript(
      '(' + C.preferenceControl.toString() + ')(' + JSON.stringify(C.ids[key]) + ')',
    );
  const save = async (wc, key, desired) => {
    const before = settings(),
      target = await control(wc, key),
      beforeInstalls = installs().length;
    if (!target?.text || target.checked === desired) throw Error('原偏好切换前态不符');
    const previousEvents = await wc.executeJavaScript('window.__subtitlePreferenceObservation()');
    const clickIndex = report.clicks.length;
    if (out.saves.length === 4 && key === 'auto' && desired === false) {
      const accounting = live(),
        index = out.held.index;
      const authority = report.subtitleBegins
        .slice(out.heldIntervalStart.counts.begins)
        .filter((begin) => begin.returned === true && begin.grant)
        .at(-1)?.authority;
      const body = (value) =>
        JSON.stringify([value.sourceLanguage, value.targetLanguage, value.paragraphs]);
      const matches = report.typedCalls
        .map((call, i) => ({ call, i }))
        .filter(
          ({ call, i }) =>
            i >= out.heldIntervalStart.counts.typed &&
            call.authority === authority &&
            body(call) === body(accounting.batches[index]),
        );
      if (!(
        index >= out.heldIntervalStart.counts.provider &&
        index < accounting.providerCalls &&
        !accounting.aborted.includes(index) &&
        !accounting.released.includes(index) &&
        accounting.providerConcurrent > 0 &&
        matches.length === 1 &&
        Number.isSafeInteger(matches[0].call.authority)
      ))
        throw Error('最终停用前held请求身份或存活性不成立');
      out.beforeAutoOff = {
        accounting,
        index,
        authority,
        callIndex: matches[0].i,
        call: matches[0].call,
        clickIndex,
        observedAtMs: performance.now(),
      };
      persist();
    }
    await click(wc, target.text, target.selector);
    if (out.saves.length === 4) {
      const start = report.clicks[out.saves[3].clickIndex].actual.receivedAtMs;
      const stop = report.clicks[clickIndex].actual.receivedAtMs;
      if (!(stop > start && stop - start < 20000)) throw Error('最终停用超过held因果时间预算');
    }
    const after = await until(
      '原偏好CAS保存',
      () => {
        const next = settings(),
          add = next.settings.values.generalRule?.['subtitleRule.add'];
        return next.settings.revision === before.settings.revision + 1 &&
          next.generation === before.generation + 1 &&
          add?.[key === 'auto' ? 'autoEnableSubtitle' : 'disabled'] === desired
          ? next
          : null;
      },
      8000,
    );
    await until('新原内容脚本明确安装回执', () => installs().length > beforeInstalls, 8000);
    const observation = await wc.executeJavaScript('window.__subtitlePreferenceObservation()');
    const row = {
      key,
      desired,
      before,
      after,
      target,
      clickIndex,
      observation: {
        rows: observation.rows.slice(previousEvents.rows.length),
        overflow: observation.overflow,
      },
      installBefore: beforeInstalls,
      installAfter: installs().length,
      install: installs().at(-1),
      readback: await control(wc, key),
    };
    out.saves.push(row);
    persist();
    return row;
  };
  const mediaPress = (key) => nativeClick(page, C.controls[key]);
  const tick = async (seek = true) => {
    if (seek) {
      await mediaPress('first');
      await until(
        '原生seek稳定',
        async () => {
          const s = await read();
          return (
            s.media?.paused && !s.media.seeking && Math.abs(s.media.currentTime - 0.75) < 1 / 15
          );
        },
        5000,
      );
    }
    await mediaPress('tick');
    await until(
      '实际短播放后暂停',
      async () => {
        const s = await read();
        return s.media?.paused && !s.media.busy && !s.media.seeking && s.media.currentTime > 0.75;
      },
      5000,
    );
  };
  out.initialSettings = settings();
  await until('媒体加载', async () => (await read()).media?.readyState >= 2, 8000);
  await sample('initial');
  let options = await open();
  out.initialControls = {
    auto: await control(options, 'auto'),
    disabled: await control(options, 'disabled'),
  };
  await save(options, 'auto', false);
  await close(options);
  await tick();
  await delay(350);
  await sample('off');
  options = await open();
  await save(options, 'auto', true);
  await close(options);
  await tick();
  await until(
    '原双语字幕',
    async () => {
      const s = await read();
      return s.captions?.[0]?.source?.trim() && s.captions[0].target?.includes(C.targetPrefix);
    },
    10000,
  );
  await sample('on');
  await capture(page, 'subtitle-preferences-on');
  out.sourceSnapshots.push({ phase: 'on', snapshot: await invoke('page', 'snapshot', tab.id) });
  await sample('pause-before');
  await delay(350);
  await sample('pause-after');
  options = await open();
  await save(options, 'disabled', true);
  await close(options);
  await tick();
  await delay(350);
  await sample('disabled');
  fs.writeFileSync(path.join(root, 'hold-next-subtitle'), 'hold once\n', { flag: 'wx' });
  options = await open();
  out.heldIntervalStart = { counts: counts(), accounting: live() };
  await save(options, 'disabled', false);
  await close(options);
  await tick(false);
  out.held = await until(
    '父服务已hold实际字幕请求',
    () => {
      const file = path.join(root, 'subtitle-held.json');
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    },
    8000,
  );
  await sample('held');
  options = await open();
  await save(options, 'auto', false);
  await close(options);
  await sample('cancelled');
  const cancelledAccounting = await until(
    '旧实际物理请求取消',
    () => {
      const value = live();
      return value.aborted?.includes(out.held.index) ? value : null;
    },
    8000,
  );
  out.cancelObserved = {
    index: out.held.index,
    aborted: [...cancelledAccounting.aborted],
    accounting: cancelledAccounting,
    observedAtMs: performance.now(),
  };
  if (cancelledAccounting.released.includes(out.held.index))
    throw Error('held在取消观测之前已释放');
  fs.writeFileSync(path.join(root, 'release-' + out.held.index), 'release\n', { flag: 'wx' });
  out.releaseObserved = {
    accounting: await until(
      '父服务迟到释放记录',
      () => {
        const value = live();
        return value.released?.includes(out.held.index) ? value : null;
      },
      8000,
    ),
    observedAtMs: performance.now(),
  };
  await tick();
  await delay(650);
  await sample('late-release');
  options = await open();
  out.reopenedControls = {
    auto: await control(options, 'auto'),
    disabled: await control(options, 'disabled'),
  };
  out.finalSettings = settings();
  await close(options);
  out.nativeLedger = await page.executeJavaScript(
    '({events:window.__subtitleQualification.events(),controls:window.__subtitleQualification.controls()})',
  );
  out.elapsedMs = performance.now() - started;
  guard();
  check('subtitlePreferencesScenarioCompleted', true);
  check('noNativeExtension', page.session.extensions.getAllExtensions().length === 0);
  persist();
};
