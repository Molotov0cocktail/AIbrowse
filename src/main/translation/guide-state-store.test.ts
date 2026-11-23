import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TranslationGuideStateStore } from './guide-state-store';

const roots: string[] = [];
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'translation-guide-'));
  roots.push(root);
  const file = path.join(root, 'translation', 'ui-state.json');
  return { root, file, store: new TranslationGuideStateStore(file) };
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
describe('主进程引导关闭状态', () => {
  it('缺文件只读false；原子写入后重开为true，重复dismiss不重写', () => {
    const f = fixture();
    expect(f.store.read()).toBe(false);
    expect(fs.existsSync(path.dirname(f.file))).toBe(false);
    expect(f.store.dismiss()).toBe(true);
    expect(JSON.parse(fs.readFileSync(f.file, 'utf8'))).toEqual({
      version: 1,
      floatGuideDismissed: true,
    });
    const stat = fs.statSync(f.file);
    expect(new TranslationGuideStateStore(f.file).read()).toBe(true);
    expect(f.store.dismiss()).toBe(true);
    expect(fs.statSync(f.file).ino).toBe(stat.ino);
    expect(fs.readdirSync(path.dirname(f.file))).toEqual(['ui-state.json']);
  });
  it.each([
    '{',
    '{}',
    '{"version":2,"floatGuideDismissed":true}',
    '{"version":1,"floatGuideDismissed":false}',
    '{"version":1,"floatGuideDismissed":true,"secret":"private"}',
    ' '.repeat(257),
  ])('坏文件不覆盖或回显正文：%#', (bytes) => {
    const f = fixture();
    fs.mkdirSync(path.dirname(f.file));
    fs.writeFileSync(f.file, bytes);
    expect(() => f.store.read()).toThrow('翻译引导状态不可用');
    expect(() => f.store.dismiss()).toThrow('翻译引导状态不可用');
    expect(fs.readFileSync(f.file, 'utf8')).toBe(bytes);
    expect(fs.readdirSync(path.dirname(f.file))).toEqual(['ui-state.json']);
  });
  it('拒绝硬链接且不修改另一名字的文件', () => {
    const f = fixture();
    fs.mkdirSync(path.dirname(f.file));
    const other = path.join(f.root, 'other.json');
    fs.writeFileSync(other, '{"version":1,"floatGuideDismissed":true}');
    fs.linkSync(other, f.file);
    expect(() => f.store.read()).toThrow();
    expect(() => f.store.dismiss()).toThrow();
    expect(fs.statSync(other).nlink).toBe(2);
  });
  it('拒绝junction祖先与已绑定目录替换', () => {
    const f = fixture();
    const other = path.join(f.root, 'other');
    fs.mkdirSync(other);
    fs.symlinkSync(other, path.dirname(f.file), 'junction');
    expect(() => f.store.read()).toThrow();
    fs.unlinkSync(path.dirname(f.file));
    fs.mkdirSync(path.dirname(f.file));
    expect(f.store.read()).toBe(false);
    fs.renameSync(path.dirname(f.file), path.join(f.root, 'old'));
    fs.mkdirSync(path.dirname(f.file));
    expect(() => f.store.dismiss()).toThrow();
    expect(fs.existsSync(f.file)).toBe(false);
  });
  it('打开后路径替换不能冒充同一文件', () => {
    const f = fixture();
    f.store.dismiss();
    const original = fs.openSync;
    vi.spyOn(fs, 'openSync').mockImplementationOnce((file, flags, mode) => {
      const fd = original(file, flags, mode);
      fs.renameSync(f.file, f.file + '.old');
      fs.writeFileSync(f.file, '{"version":1,"floatGuideDismissed":true}');
      return fd;
    });
    expect(() => f.store.read()).toThrow();
  });
  it.each(['fsyncSync', 'linkSync'] as const)('失败%s不伪提交并保留临时原件', (method) => {
    const f = fixture();
    vi.spyOn(fs, method).mockImplementationOnce(() => {
      throw Error('private');
    });
    expect(() => f.store.dismiss()).toThrow('翻译引导状态不可用');
    expect(f.store.read()).toBe(false);
    const files = fs.readdirSync(path.dirname(f.file));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^ui-state\.json\.tmp-/);
    expect(JSON.parse(fs.readFileSync(path.join(path.dirname(f.file), files[0]), 'utf8'))).toEqual({
      version: 1,
      floatGuideDismissed: true,
    });
  });
  it('临时文件硬链接替换拒绝发布', () => {
    const f = fixture();
    const sync = fs.fsyncSync;
    vi.spyOn(fs, 'fsyncSync').mockImplementationOnce((fd) => {
      sync(fd);
      const temporary = fs.readdirSync(path.dirname(f.file))[0];
      fs.linkSync(path.join(path.dirname(f.file), temporary), path.join(f.root, 'linked'));
    });
    expect(() => f.store.dismiss()).toThrow();
    expect(fs.existsSync(f.file)).toBe(false);
  });
  it('fsync后出现其他目标不覆盖，保留临时文件和竞争目标', () => {
    const f = fixture();
    const sync = fs.fsyncSync;
    vi.spyOn(fs, 'fsyncSync').mockImplementationOnce((fd) => {
      sync(fd);
      fs.writeFileSync(f.file, 'untouched');
    });
    expect(() => f.store.dismiss()).toThrow();
    expect(fs.readFileSync(f.file, 'utf8')).toBe('untouched');
    expect(fs.readdirSync(path.dirname(f.file))).toHaveLength(2);
  });
  it('GS-R1发布最后一刻出现损坏目标不能覆盖，保留两份不同原件', () => {
    const f = fixture();
    const link = fs.linkSync,
      rename = fs.renameSync;
    const competing = 'concurrent-corrupt-sentinel';
    vi.spyOn(fs, 'linkSync').mockImplementationOnce((from, to) => {
      fs.writeFileSync(f.file, competing);
      link(from, to);
    });
    vi.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
      fs.writeFileSync(f.file, competing);
      rename(from, to);
    });
    expect(() => f.store.dismiss()).toThrow('翻译引导状态不可用');
    expect(fs.readFileSync(f.file, 'utf8')).toBe(competing);
    const temporary = fs
      .readdirSync(path.dirname(f.file))
      .find((name) => name.startsWith('ui-state.json.tmp-'))!;
    expect(fs.readFileSync(path.join(path.dirname(f.file), temporary), 'utf8')).toBe(
      '{"version":1,"floatGuideDismissed":true}',
    );
    expect(fs.statSync(f.file).ino).not.toBe(
      fs.statSync(path.join(path.dirname(f.file), temporary)).ino,
    );
  });
  it('发布后unlink失败保留两个同文件名字，当前与重开均不得伪成功', () => {
    const f = fixture();
    vi.spyOn(fs, 'unlinkSync').mockImplementationOnce(() => {
      throw Error('private');
    });
    expect(() => f.store.dismiss()).toThrow('翻译引导状态不可用');
    expect(fs.readdirSync(path.dirname(f.file))).toHaveLength(2);
    expect(fs.statSync(f.file).nlink).toBe(2);
    expect(() => f.store.read()).toThrow();
    expect(() => new TranslationGuideStateStore(f.file).dismiss()).toThrow();
    expect(fs.readdirSync(path.dirname(f.file))).toHaveLength(2);
  });
  it('发布后临时名字被换成别的文件不删除替换者', () => {
    const f = fixture();
    const link = fs.linkSync;
    let replaced = '';
    vi.spyOn(fs, 'linkSync').mockImplementationOnce((from, to) => {
      link(from, to);
      replaced = String(from);
      fs.renameSync(replaced, replaced + '.original');
      fs.writeFileSync(replaced, 'other');
    });
    expect(() => f.store.dismiss()).toThrow();
    expect(fs.readFileSync(replaced, 'utf8')).toBe('other');
    expect(fs.statSync(f.file).nlink).toBe(2);
  });
  it('拒绝无效UTF8，文件内容不改', () => {
    const f = fixture();
    fs.mkdirSync(path.dirname(f.file));
    const bytes = Buffer.from([0xff]);
    fs.writeFileSync(f.file, bytes);
    expect(() => f.store.dismiss()).toThrow();
    expect(fs.readFileSync(f.file)).toEqual(bytes);
  });
  it('真实独立Node进程写入后下一进程读取，零native/Provider', () => {
    const f = fixture();
    const module = new URL('./guide-state-store.ts', import.meta.url).href;
    const run = (operation: string) =>
      spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { TranslationGuideStateStore } from ${JSON.stringify(module)}; const store = new TranslationGuideStateStore(process.argv[1]); process.stdout.write(JSON.stringify(store.${operation}()));`,
          f.file,
        ],
        { encoding: 'utf8', timeout: 10000 },
      );
    for (const operation of ['dismiss', 'read']) {
      const result = run(operation);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe('true');
    }
  });
});
