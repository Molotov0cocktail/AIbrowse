import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Script } from 'node:vm';
import { extractFile, getRawHeader, statFile } from '@electron/asar';
import { parseBuildProvenance } from './build-provenance.ts';
import { boundFile, cases, payload } from './final-runtime-security-check.ts';
import { verifyPackagedDirectory } from './package-policy.ts';

const mainMember = 'out\\release\\main\\index.js';
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

function sentinel(profile: string, canary: string): string {
  return [
    "const { app } = require('electron');",
    `if (app.getPath('userData') !== ${JSON.stringify(profile)}) app.exit(78);`,
    `else { require('node:fs').writeFileSync(${JSON.stringify(canary)}, 'executed', { flag: 'wx' }); app.exit(0); }`,
    '',
  ].join('\n');
}

function verifySentinelControl(script: string, profile: string, canary: string): void {
  const compiled = new Script(script);
  let hit = false;
  let exited: number | undefined;
  const run = (configuredProfile: string): void =>
    compiled.runInNewContext(
      {
        require(name: string) {
          if (name === 'electron') {
            return {
              app: {
                getPath: () => configuredProfile,
                exit: (code: number) => {
                  exited = code;
                },
              },
            };
          }
          assert.equal(name, 'node:fs');
          return {
            writeFileSync(path: string, content: string, options: { flag: string }) {
              assert.equal(path, canary);
              assert.equal(content, 'executed');
              assert.equal(options.flag, 'wx');
              hit = true;
            },
          };
        },
      },
      { timeout: 1_000 },
    );
  run(profile + '.wrong');
  assert.equal(exited, 78);
  assert.equal(hit, false);
  run(profile);
  assert.equal(exited, 0);
  assert.equal(hit, true);
}

async function prepare(): Promise<void> {
  const start = performance.now();
  const [packageRoot, manifestPath, manifestSha, scope] = process.argv.slice(2);
  assert(process.argv.length === 6 && packageRoot && manifestPath && manifestSha && scope);
  assert([packageRoot, manifestPath, scope].every(isAbsolute));
  const repository = resolve(import.meta.dirname, '../..');
  assert.equal(dirname(scope), join(repository, 'log', 'stage7-e1'));
  assert.equal(realpathSync.native(dirname(scope)).toLowerCase(), dirname(scope).toLowerCase());
  assert(/^current-runtime-security-[a-f0-9]{32}$/u.test(basename(scope)));
  assert(!existsSync(scope));
  const manifestBytes = boundFile(manifestPath, manifestSha, 4 * 1024 * 1024);
  const manifest = parseBuildProvenance(JSON.parse(manifestBytes.toString('utf8')) as unknown);
  assert(manifest.candidateEligible && !manifest.source.dirty);
  const verified = await verifyPackagedDirectory(packageRoot);
  const files = payload(packageRoot);
  assert.deepEqual(files, manifest.payload.packageFiles);
  assert.equal(verified.asarSha256, manifest.payload.asar.sha256);
  assert.equal(verified.executableSha256, manifest.payload.executable.sha256);
  mkdirSync(scope);
  const fixtures = [];
  for (const scene of cases) {
    const destination = join(scope, scene);
    const profile = join(scope, scene + '-profile');
    const canary = join(scope, scene + '-canary.txt');
    mkdirSync(destination);
    mkdirSync(profile);
    const script = sentinel(profile, canary);
    verifySentinelControl(script, profile, canary);
    for (const file of files) {
      if (file.path === 'resources/app.asar') continue;
      const target = join(destination, file.path);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(packageRoot, file.path), target, constants.COPYFILE_EXCL);
      assert(performance.now() - start < 180_000, '准备超时，未启动产品');
    }
    assert.deepEqual(
      payload(destination),
      files.filter((member) => member.path !== 'resources/app.asar'),
    );
    const asar = join(destination, 'resources', 'app.asar');
    const sourceAsar = join(packageRoot, 'resources', 'app.asar');
    const original = boundFile(sourceAsar, verified.asarSha256, 64 * 1024 * 1024);
    const packageJson = JSON.parse(extractFile(sourceAsar, 'package.json').toString('utf8')) as {
      main?: unknown;
      type?: unknown;
    };
    assert.equal(String(packageJson.main).replaceAll('/', '\\'), mainMember);
    assert(packageJson.type !== 'module');
    let mutation: { originalMainSha256: string; replacedMainSha256: string } | null = null;
    if (scene === 'content-tamper') {
      const header = getRawHeader(sourceAsar);
      const entry = statFile(sourceAsar, mainMember, false);
      assert(!('files' in entry) && !('link' in entry) && !entry.unpacked);
      const offset = 8 + header.headerSize + Number(entry.offset);
      assert(Number.isSafeInteger(offset) && offset >= 8 + header.headerSize);
      assert(offset + entry.size <= original.length && entry.size > Buffer.byteLength(script));
      assert.deepEqual(
        original.subarray(offset, offset + entry.size),
        extractFile(sourceAsar, mainMember),
      );
      const changed = Buffer.from(original);
      changed.fill(32, offset, offset + entry.size);
      changed.write(script, offset, 'utf8');
      const replacement = changed.subarray(offset, offset + entry.size);
      verifySentinelControl(replacement.toString('utf8'), profile, canary);
      assert(!replacement.equals(original.subarray(offset, offset + entry.size)));
      mutation = {
        originalMainSha256: sha(original.subarray(offset, offset + entry.size)),
        replacedMainSha256: sha(replacement),
      };
      writeFileSync(asar, changed, { flag: 'wx' });
      const reread = boundFile(asar, sha(changed), 64 * 1024 * 1024);
      assert.deepEqual(reread.subarray(0, offset), original.subarray(0, offset));
      assert.deepEqual(
        reread.subarray(offset + entry.size),
        original.subarray(offset + entry.size),
      );
      assert.deepEqual(getRawHeader(asar), header);
    } else {
      writeFileSync(asar + '.removed', original, { flag: 'wx' });
      assert(!existsSync(asar));
      assert.equal(
        sha(boundFile(asar + '.removed', undefined, 64 * 1024 * 1024)),
        verified.asarSha256,
      );
      const loose = join(destination, 'resources', 'app');
      mkdirSync(loose);
      writeFileSync(
        join(loose, 'package.json'),
        '{"name":"aibrowse-boundary-fixture","main":"index.js"}\n',
        { flag: 'wx' },
      );
      writeFileSync(join(loose, 'index.js'), script, { flag: 'wx' });
    }
    fixtures.push({ scene, profile, canary, mutation, files: payload(destination) });
  }
  assert.deepEqual(payload(packageRoot), files, '原包变动');
  const prepared = join(scope, 'prepared.json');
  writeFileSync(
    prepared,
    JSON.stringify(
      {
        source: manifest.source,
        manifestSha,
        scope,
        packageRoot,
        files,
        fixtures,
        sentinelControls: 4,
        launchBudgetMs: 6000,
        toolSha256: sha(boundFile(import.meta.filename)),
      },
      null,
      2,
    ),
    { flag: 'wx' },
  );
  process.stdout.write(sha(boundFile(prepared)) + '\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await prepare();
}
