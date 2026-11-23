import fs from 'node:fs';
import { Buffer } from 'node:buffer';
import path from 'node:path';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { setTimeout, clearTimeout } from 'node:timers';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { FIXTURE } from './free-live-result.mjs';
const root = process.env.AIBROWSE_FREE_ROOT;
const program = process.env.AIBROWSE_FREE_PROGRAM;
const require = createRequire(import.meta.url);
const result = {
  completed: false,
  userData: false,
  userKey: false,
  fallbackCalls: 0,
  totalRequests: 0,
  services: [],
};
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(result, null, 2));
function readProgram() {
  for (let cursor = program; ; cursor = path.dirname(cursor)) {
    const st = fs.lstatSync(cursor);
    if (st.isSymbolicLink()) throw Error('asset');
    if (path.dirname(cursor) === cursor) break;
  }
  const before = fs.lstatSync(program);
  if (!before.isFile() || before.nlink !== 1 || before.size > 16000000) throw Error('asset');
  const fd = fs.openSync(program, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(fd);
    if (opened.ino !== before.ino || opened.dev !== before.dev || opened.size !== before.size)
      throw Error('asset');
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw Error('asset');
      offset += count;
    }
    const after = fs.fstatSync(fd);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.nlink !== 1)
      throw Error('asset');
    if (
      createHash('sha256').update(bytes).digest('hex') !==
      '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e'
    )
      throw Error('asset');
    return bytes.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}
const safeError = (error) => {
  const code = error?.cause?.code ?? error?.code;
  return [
    'ENOTFOUND',
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'UND_ERR_CONNECT_TIMEOUT',
    'CERT_HAS_EXPIRED',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  ].includes(code)
    ? code
    : 'network-error';
};
try {
  fs.closeSync(fs.openSync(path.join(root, 'started.once'), 'wx'));
  const { FreeServiceTranslationAdapter, extractGoogleClientKey } = require(
    path.join(root, 'adapter.cjs'),
  );
  const key = extractGoogleClientKey(readProgram());
  result.programSha256 = '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e';
  for (const service of ['google', 'bing']) {
    const targetLanguage = service === 'google' ? 'zh-CN' : 'zh-Hans';
    const entry = {
      service,
      targetLanguage,
      requests: 0,
      category: 'not-started',
      durationMs: 0,
      translations: [],
    };
    result.services.push(entry);
    const start = performance.now();
    const controller = new globalThis.AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    const request = async (url, init) => {
      const expected =
        service === 'google'
          ? 'https://translate-pa.googleapis.com/v1/translateHtml'
          : 'https://edge.microsoft.com/translate/translatetext?from=en&to=zh-Hans&isEnterpriseClient=false';
      if (
        url !== expected ||
        init.method !== 'POST' ||
        init.redirect !== 'error' ||
        init.credentials !== 'omit' ||
        entry.requests !== 0 ||
        result.totalRequests >= 2
      )
        throw Error('request-budget');
      entry.requests++;
      result.totalRequests++;
      entry.category = 'pending';
      persist();
      try {
        const response = await globalThis.fetch(url, init);
        entry.httpStatus = response.status;
        entry.category = response.ok ? 'protocol-error' : 'http-error';
        return response;
      } catch (error) {
        entry.category =
          controller.signal.aborted || init.signal.aborted
            ? 'timeout-or-cancelled'
            : safeError(error);
        throw Error('network', { cause: error });
      }
    };
    try {
      entry.translations = await new FreeServiceTranslationAdapter(service, key, request).translate(
        { sourceLanguage: 'en', targetLanguage, paragraphs: FIXTURE },
        controller.signal,
      );
      entry.category = 'success';
    } catch {
      if (entry.category === 'not-started' || entry.category === 'pending')
        entry.category = 'adapter-error';
    } finally {
      clearTimeout(timeout);
      entry.durationMs = Math.round(performance.now() - start);
      persist();
    }
  }
  result.completed = true;
  persist();
} catch {
  result.failure = 'preflight-or-worker-error';
  persist();
  process.exitCode = 1;
}
