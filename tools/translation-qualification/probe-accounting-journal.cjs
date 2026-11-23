/* global require, module */
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs');
const path = require('node:path');
const { Buffer } = require('node:buffer');
const publishers = new Map();
const MAX_BYTES = 16 * 1048576;
const MAX_RECORDS = 1024;
const failure = () => Error('资格账本损坏、未提交或超出预算');
function validSnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const numeric = ['requests', 'rejected', 'providerCalls', 'realProviderCalls'];
  const arrays = ['batches', 'aborted', 'released'];
  const optional = ['providerConcurrent', 'maxProviderConcurrent'];
  if (Reflect.ownKeys(value).some((key) => ![...numeric, ...arrays, ...optional].includes(key)))
    return false;
  for (const key of [...numeric, ...arrays, ...optional]) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor && optional.includes(key)) continue;
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return false;
    if (arrays.includes(key)) {
      if (!Array.isArray(descriptor.value) || descriptor.value.length > 1024) return false;
    } else if (!Number.isSafeInteger(descriptor.value) || descriptor.value < 0) return false;
  }
  return true;
}
function checkedFile(file, missing = false) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw failure();
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > MAX_BYTES)
      throw failure();
    return stat.size;
  } catch (error) {
    if (missing && error.code === 'ENOENT') return 0;
    throw failure();
  }
}
function publish(file, snapshot) {
  if (!validSnapshot(snapshot)) throw failure();
  const previous = publishers.get(file);
  const size = checkedFile(file, !previous);
  if ((!previous && size !== 0) || (previous && size !== previous.bytes)) throw failure();
  const sequence = (previous?.sequence ?? 0) + 1;
  const row = JSON.stringify({ version: 1, sequence, snapshot }) + '\n';
  const bytes = Buffer.byteLength(row);
  if (sequence > MAX_RECORDS || bytes > 1048576 || size + bytes > MAX_BYTES) throw failure();
  // One producer appends; the newline commits a record. A partial write is retained and blocks further publication.
  fs.appendFileSync(file, row, { flag: previous ? 'a' : 'ax' });
  publishers.set(file, { sequence, bytes: size + bytes });
}
function parse(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_BYTES) throw failure();
  const committed = text.lastIndexOf('\n');
  if (committed < 0) throw failure();
  const rows = text.slice(0, committed).split('\n');
  if (rows.length > MAX_RECORDS) throw failure();
  let latest;
  for (let index = 0; index < rows.length; index++) {
    let record;
    try {
      record = JSON.parse(rows[index]);
    } catch {
      throw failure();
    }
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      Object.keys(record).length !== 3 ||
      Object.keys(record).some((key) => !['version', 'sequence', 'snapshot'].includes(key)) ||
      record.version !== 1 ||
      record.sequence !== index + 1 ||
      !validSnapshot(record.snapshot)
    )
      throw failure();
    latest = record.snapshot;
  }
  return latest;
}
function read(file) {
  checkedFile(file);
  return parse(fs.readFileSync(file, 'utf8'));
}
module.exports = { publish, read, parse };
