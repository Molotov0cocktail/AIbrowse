import { Buffer } from 'node:buffer';
import { closeSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

function regularFile(root, relative, maximum) {
  const path = join(root, relative);
  const stat = lstatSync(path, { bigint: true });
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1n ||
    stat.size < 1n ||
    stat.size > BigInt(maximum)
  )
    throw new Error('升级见证文件越界');
  if (
    process.platform === 'win32' &&
    realpathSync.native(path).toLowerCase() !== path.toLowerCase()
  )
    throw new Error('升级见证文件路径漂移');
  return { path, stat };
}

function checkUnchanged({ path, stat }) {
  const after = lstatSync(path, { bigint: true });
  for (const key of ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs']) {
    if (after[key] !== stat[key]) throw new Error('升级见证检查期间发生写入');
  }
}

function verifyColdDatabase(path) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (lstatSync(path + suffix, { throwIfNoEntry: false }))
      throw new Error('升级见证数据库未关闭');
  }
}

export function verifyCurrentUpgradeWitness(root, id) {
  if (!/^[a-f0-9]{32}$/u.test(id)) throw new Error('升级见证ID无效');
  const dbFile = regularFile(root, join('sources', 'sources.db'), 64 * 1024 * 1024);
  const setting = regularFile(root, 'app-preferences.json', 1024);
  verifyColdDatabase(dbFile.path);
  const uri = pathToFileURL(dbFile.path);
  uri.search = 'mode=ro&immutable=1';
  const database = new DatabaseSync(uri.href, { readOnly: true, allowExtension: false });
  let matched;
  try {
    database.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    matched = database
      .prepare(
        `SELECT COUNT(*) AS matches FROM sources
        WHERE scope = 'page' AND url = ? AND name = ? AND user_note = ?
          AND share_mode = 'blocked' AND deleted_at IS NULL AND created_by = 'user'`,
      )
      .get(
        `https://example.invalid/e5-${id}`,
        `E5 Upgrade Witness ${id.slice(0, 8)}`,
        'AIbrowse internal E5 synthetic witness',
      ).matches;
  } finally {
    database.close();
  }
  const bytes = Buffer.alloc(1025);
  const fd = openSync(setting.path, 'r');
  let size;
  try {
    size = readSync(fd, bytes, 0, bytes.length, 0);
  } finally {
    closeSync(fd);
  }
  if (BigInt(size) !== setting.stat.size) throw new Error('升级设置读取长度变化');
  const saved = JSON.parse(bytes.toString('utf8', 0, size));
  const trayOn =
    saved &&
    Object.keys(saved).sort().join(',') === 'runInTray,version' &&
    saved.version === 1 &&
    saved.runInTray === true;
  checkUnchanged(dbFile);
  checkUnchanged(setting);
  verifyColdDatabase(dbFile.path);
  if (matched !== 1 || !trayOn) throw new Error('固定升级合成见证不匹配');
  return { syntheticSource: true, traySetting: true };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.platform !== 'win32' || process.argv.length !== 3 || !process.env.APPDATA)
      throw new Error('升级见证入口无效');
    const dataRoot = join(process.env.APPDATA, 'aibrowse');
    const root = lstatSync(dataRoot);
    if (!root.isDirectory() || root.isSymbolicLink()) throw new Error('升级见证根目录无效');
    const result = verifyCurrentUpgradeWitness(dataRoot, process.argv[2]);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch {
    process.stderr.write('当前升级见证验证失败\n');
    process.exitCode = 1;
  }
}
