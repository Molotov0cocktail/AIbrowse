import { app, session, webContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { TranslationClientSettingsStore } from '../../src/main/translation/client-settings';

const root = process.env.AIBROWSE_SETTINGS_LOCK_ROOT;
const phase = process.env.AIBROWSE_SETTINGS_LOCK_PHASE;
if (!root || !path.isAbsolute(root) || !['owner', 'contender', 'recovery'].includes(phase ?? ''))
  throw new Error('设置所有权实验参数无效');
const output = path.join(root, phase + '.json');
const profile = path.join(root, 'fresh-profile');
const settingsFile = path.join(profile, 'translation', 'client.json');
const initial = {
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  interfaceLanguage: 'zh-CN',
  translationMode: 'dual' as const,
  translationPosition: 'after' as const,
  translationTheme: 'none',
  pcFloatBall: { enable: true },
};
const result: Record<string, unknown> = {
  phase,
  pid: process.pid,
  acquired: false,
  writerConstructed: false,
  writes: 0,
  networkAttempts: 0,
  willQuit: false,
  completed: false,
};
const write = () => fs.writeFileSync(output, JSON.stringify(result, null, 2));
const digest = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// This small entry models production's native-lock-before-writer order; it is not index.ts.
app.setName('aibrowse-settings-lock-qualification');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.commandLine.appendSwitch('disable-background-networking');
app.on('second-instance', () => {
  result.secondInstanceSeen = true;
  write();
});
app.on('will-quit', () => {
  result.willQuit = true;
  write();
});
const acquired = app.requestSingleInstanceLock();
result.acquired = acquired;
if (!acquired) {
  result.completed = phase === 'contender';
  write();
  app.quit();
} else {
  void app.whenReady().then(() => {
    session.defaultSession.webRequest.onBeforeRequest((_details, callback) => {
      result.networkAttempts = Number(result.networkAttempts) + 1;
      callback({ cancel: true });
      write();
    });
    if (phase === 'contender') {
      result.error = '竞争进程意外取得所有权';
      write();
      app.exit(2);
      return;
    }
    try {
      const store = new TranslationClientSettingsStore(settingsFile, initial);
      result.writerConstructed = true;
      result.beforeRevision = store.read().revision;
      result.webContentsCount = webContents.getAllWebContents().length;
      if (phase === 'recovery') {
        result.afterRevision = store.save(1, { ...initial, targetLanguage: 'ja' }).revision;
        result.writes = 1;
        result.savedTarget = store.read().values.targetLanguage;
        result.completed = true;
        write();
        app.quit();
        return;
      }
      result.afterRevision = store.save(0, initial).revision;
      result.writes = 1;
      result.committedSha256 = digest(settingsFile);
      result.ready = true;
      write();
      const poll = setInterval(() => {
        if (!fs.existsSync(path.join(root, 'inject-fault'))) return;
        clearInterval(poll);
        let fsynced = false;
        const fsync = fs.fsyncSync;
        const rename = fs.renameSync;
        fs.fsyncSync = (fd) => {
          fsync(fd);
          fsynced = true;
        };
        fs.renameSync = (from, to) => {
          if (String(from).startsWith(settingsFile + '.tmp-') && String(to) === settingsFile) {
            result.fault = {
              point: 'after-fsync-before-rename',
              fsynced,
              temp: path.basename(String(from)),
              tempSha256: digest(String(from)),
              tempRevision: JSON.parse(fs.readFileSync(from, 'utf8')).revision,
              committedRevision: store.read().revision,
              committedSha256: digest(settingsFile),
            };
            result.injectedExit = 91;
            write();
            // Electron overrides process.exit with asynchronous app.exit. The native Node
            // exit must not return, otherwise save would proceed into rename and finally.
            const nativeExit: unknown = Reflect.get(process, 'reallyExit');
            if (typeof nativeExit !== 'function') throw new Error('缺少原生故障退出接点');
            nativeExit.call(process, 91);
            throw new Error('原生故障退出接点意外返回');
          }
          return rename(from, to);
        };
        try {
          store.save(1, { ...initial, translationMode: 'translation' });
          result.error = '故障接点未命中';
          write();
          app.exit(2);
        } catch {
          result.error = '故障接点前写入失败';
          write();
          app.exit(2);
        }
      }, 25);
    } catch {
      result.error = '设置所有权实验失败';
      write();
      app.exit(2);
    }
  });
}
