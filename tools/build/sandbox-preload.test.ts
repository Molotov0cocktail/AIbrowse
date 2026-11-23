import { describe, expect, it, vi } from 'vitest';
import type { Plugin } from 'vite';
import { assertSandboxPreload, disableNonTtyIsolatedProgress } from './sandbox-preload';

describe('沙箱 preload 构建边界', () => {
  it('管道只关闭固定上游进度钩子，构建和错误诊断钩子保持', () => {
    const hook = vi.fn();
    const isolate: Plugin = {
      name: 'vite:isolate-entries',
      renderStart: hook,
      generateBundle: hook,
      load: hook,
    };
    const reporter: Plugin = { name: 'vite:transform-reporter', transform: hook };
    const other: Plugin = { name: 'product-transform', transform: hook, renderStart: hook };
    disableNonTtyIsolatedProgress([isolate, reporter, other], false);
    expect(isolate.renderStart).toBeUndefined();
    expect(reporter.transform).toBeUndefined();
    expect(isolate.load).toBe(hook);
    expect(isolate.generateBundle).toBe(hook);
    expect(other.transform).toBe(hook);
    expect(other.renderStart).toBe(hook);
  });
  it('终端仍使用上游原进度输出', () => {
    const hook = vi.fn();
    const isolate: Plugin = { name: 'vite:isolate-entries', renderStart: hook };
    const reporter: Plugin = { name: 'vite:transform-reporter', transform: hook };
    disableNonTtyIsolatedProgress([isolate, reporter], true);
    expect(isolate.renderStart).toBe(hook);
    expect(reporter.transform).toBe(hook);
  });
  it.each(['index.js', 'qualified-userscripts.js', 'translation-ui.js', 'pdf-reader.js'])(
    '%s 保留唯一 Electron 模块与内联普通逻辑',
    (file) => {
      expect(() =>
        assertSandboxPreload(
          file,
          `"use strict"; const { ipcRenderer } = require("electron"); const text = 'require("node:fs")'; exports.value = () => ipcRenderer.invoke(text);`,
        ),
      ).not.toThrow();
    },
  );
  it.each([
    'const shared = require("./chunks/translation-glossary-RawMuKwm.js");',
    'const fs = require("node:fs");',
    'const buffer = require("buffer");',
    'const dependency = require("third-party");',
    'const dependency = require(name);',
    'const dependency = require(`electron`);',
    'const load = require; load("electron");',
    'const dependency = module.require("electron");',
    'const dependency = require.resolve("electron");',
    'const dependency = new require("electron");',
    'const dependency = require("electron", "other");',
    'const dependency = import("electron");',
    'import { ipcRenderer } from "electron";',
    'export { ipcRenderer } from "electron";',
  ])('拒绝无法在固定沙箱运行的模块加载：%s', (code) => {
    expect(() => assertSandboxPreload('translation-ui.js', code)).toThrow('运行时模块加载');
  });
  it.each(['chunks/shared.js', 'other.js', 'index.js.map', 'icon.svg'])(
    '拒绝独立入口之外的产物 %s',
    (file) => {
      expect(() => assertSandboxPreload(file, 'const value = 1;')).toThrow('非独立入口');
    },
  );
});
