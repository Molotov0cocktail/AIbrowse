import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';

// Explicit offline preparation only; never imported by the application.
const names = ['subtitle-JTy2EYfuiJYIHp4J.png', 'subtitle-mobile-GAYZahvqcqHVlL34.png'];
const directory = path.resolve(process.argv[2] || '');
if (!process.argv[2] || fs.existsSync(directory)) throw Error('需要新的独立输出目录');
fs.mkdirSync(directory, { recursive: true });
const ledger = {
  startedAt: new Date().toISOString(),
  requests: 0,
  limit: { requests: 4, bytesPerImage: 2097152, totalBytes: 4194304, milliseconds: 60000 },
  assets: [],
};
const deadline = Date.now() + 60000;
let total = 0;
try {
  for (const name of names) {
    const source = `https://s.immersivetranslate.com/assets/r2-uploads/${name}`;
    const record = { name, source, classification: 'pending' };
    ledger.assets.push(record);
    ledger.requests++;
    fs.writeFileSync(path.join(directory, 'acquisition.json'), JSON.stringify(ledger, null, 2));
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => request.destroy(Error('预算超时')),
        Math.min(28000, deadline - Date.now()),
      );
      const request = https.get(source, { headers: { Accept: 'image/png' } }, (response) => {
        record.status = response.statusCode;
        record.mime = response.headers['content-type'];
        if (
          response.statusCode !== 200 ||
          response.headers['content-type']?.split(';')[0] !== 'image/png'
        ) {
          response.destroy();
          reject(Error('HTTP或MIME不符（跳转不自动跟随）'));
          return;
        }
        let size = 0;
        const chunks = [];
        response.on('data', (chunk) => {
          size += chunk.length;
          total += chunk.length;
          if (size > 2097152 || total > 4194304) {
            response.destroy(Error('字节预算耗尽'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => resolve(Buffer.concat(chunks)));
        response.on('error', reject);
      });
      request.on('error', reject);
      request.on('close', () => clearTimeout(timer));
    });
    if (
      result.length < 33 ||
      result.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      result.subarray(12, 16).toString() !== 'IHDR'
    )
      throw Error('PNG身份不符');
    Object.assign(record, {
      classification: 'success',
      bytes: result.length,
      sha256: createHash('sha256').update(result).digest('hex'),
      width: result.readUInt32BE(16),
      height: result.readUInt32BE(20),
    });
    fs.writeFileSync(path.join(directory, name), result, { flag: 'wx' });
  }
} catch (error) {
  ledger.failure = error.code || 'acquisition_failed';
  const last = ledger.assets.at(-1);
  if (last?.classification === 'pending') last.classification = 'failed';
  process.exitCode = 1;
} finally {
  ledger.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(directory, 'acquisition.json'), JSON.stringify(ledger, null, 2));
  console.log(JSON.stringify(ledger, null, 2));
}
