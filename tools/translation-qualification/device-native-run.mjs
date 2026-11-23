import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { runProbeProcess } from './probe-process.mjs';
const root = path.resolve('log/translation-integration-20261107/device-native-' + randomUUID());
fs.mkdirSync(root, { recursive: true });
const files = [
  'tools/translation-qualification/device-native-probe.ts',
  'tools/translation-qualification/device-native-run.mjs',
  'tools/translation-qualification/probe-process.mjs',
  'src/main/translation/ui-device-settings.ts',
  'src/main/translation/ui-facade.ts',
  'src/main/translation/client-settings.ts',
  'node_modules/electron/dist/electron.exe',
];
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const before = Object.fromEntries(files.map((file) => [file, hash(file)]));
const outfile = path.join(root, 'probe.cjs');
const preload = path.join(root, 'preload.cjs');
await build({
  entryPoints: [files[0]],
  outfile,
  platform: 'node',
  format: 'cjs',
  bundle: true,
  external: ['electron'],
});
await build({
  stdin: {
    contents: `
import {contextBridge,ipcRenderer} from 'electron';
import {createUiDeviceSettingsGate} from './src/main/translation/ui-device-settings';
import {createTranslationUiFacade} from './src/main/translation/ui-facade';
const note=value=>ipcRenderer.send('device-probe:event',value);let gestureUntil=-1;
for(const type of ['click','input','change','keydown','keyup'])window.addEventListener(type,event=>{if((type==='click'||type==='keydown')&&event.isTrusted)gestureUntil=performance.now()+1500;note({point:'capture',type,trusted:event.isTrusted,phase:event.eventPhase});queueMicrotask(()=>note({point:'capture-microtask',type,phase:event.eventPhase}));},true);
for(const type of ['navigate','currententrychange'])navigation.addEventListener(type,event=>note({point:'navigation',type,trusted:event.isTrusted,id:navigation.currentEntry?.id,key:navigation.currentEntry?.key}));
window.addEventListener('hashchange',()=>note({point:'hashchange',href:location.href}));
const gate=createUiDeviceSettingsGate(window);
const facade=createTranslationUiFacade({kind:'options',read:()=>ipcRenderer.invoke('device-probe:read'),save:(rev,values)=>ipcRenderer.invoke('device-probe:save',rev,values),command:async()=>{},hasGesture:()=>performance.now()<=gestureUntil,consumeDeviceSetting:value=>{const claim=gate.consume(value);note({point:'consume',value,accepted:!!claim});return claim;},report:()=>{}});
contextBridge.exposeInMainWorld('deviceProbe',{prime:()=>facade.browser.storage.local.get('localConfig'),save:value=>facade.browser.storage.local.set({localConfig:{confirmSupportMouse:value}}),note});
`,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  outfile: preload,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
});
fs.writeFileSync(
  path.join(root, 'input.json'),
  JSON.stringify(
    {
      before,
      compiled: { probe: hash(outfile), preload: hash(preload) },
      purpose:
        '真实Chromium input/change信任、监听器microtask与路由身份；生产Gate/Facade/Store合成页面，非原UI验收',
      budget: { seconds: 45, scenarios: 9, network: 0, provider: 0 },
    },
    null,
    2,
  ),
);
const execution = await runProbeProcess(root, outfile, 'AIBROWSE_DEVICE_PROBE_ROOT');
const report = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
const stable = files.every((file) => hash(file) === before[file]);
const summary = {
  root,
  execution,
  stable,
  completed: report.completed,
  network: report.network,
  error: report.error,
  scenarios: report.scenarios.map((s) => ({
    name: s.name,
    saves: s.saves.length,
    events: s.events,
    state: s.state,
  })),
};
fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary) + '\n');
process.exitCode =
  execution.exitCode === 0 &&
  !execution.forced &&
  stable &&
  report.completed &&
  report.willQuit &&
  !report.error &&
  report.network === 0
    ? 0
    : 1;
