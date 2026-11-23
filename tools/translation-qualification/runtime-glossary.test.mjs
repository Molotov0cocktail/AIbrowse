import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { readGlossaryFixture, glossaryBatchFacts } from './runtime-run.mjs';

const batch = (terms) => ({
  paragraphs: [{ id: 'p', text: 'We observed a nebula through the telescope.' }],
  ...(terms === undefined ? {} : { terms }),
});
test('只有精确匹配术语产生采纳证据，缺失不冒充采用', () => {
  assert.deepEqual(glossaryBatchFacts(batch([{ source: 'nebula', target: '星云' }])), {
    hasRefs: false,
    bounded: true,
    accepted: true,
  });
  for (const terms of [undefined, []])
    assert.equal(glossaryBatchFacts(batch(terms)).accepted, false);
});
test('引用泄漏、额外词、错词、重复和领域均拒绝', () => {
  for (const terms of [
    [{ source: 'nebula', target: '星云', domain: 'unknown' }],
    [{ source: 'other', target: '星云' }],
    [{ source: 'nebula', target: 'other' }],
    [
      { source: 'nebula', target: '星云' },
      { source: 'nebula', target: '星云' },
    ],
  ])
    assert.equal(glossaryBatchFacts(batch(terms)).bounded, false);
  assert.equal(
    glossaryBatchFacts({ ...batch([{ source: 'nebula', target: '星云' }]), termRefs: [] }).bounded,
    false,
  );
  assert.equal(
    glossaryBatchFacts({
      ...batch([{ source: 'nebula', target: '星云' }]),
      paragraphs: [{ id: 'p', text: 'unrelated' }],
    }).bounded,
    false,
  );
});

// This is a declared unit fixture; it is never submitted as a native/UI evidence artifact.
test('合成快照白名单与UI采集哈希链拒绝私有内容、漂移与未完成场', () => {
  const repository = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-glossary-unit-'));
  try {
    const directory = path.join(
      repository,
      'log/translation-integration-20261107/glossary-ui-1234',
    );
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, 'glossaries-entry-saved.json');
    const value = {
      version: 1,
      revision: 4,
      clock: 123,
      terms: [
        {
          id: 'default',
          author: 'self',
          name: '默认术语库',
          description: '默认常见术语库，包含常见术语',
          matches: ['*'],
          active: true,
          order: 0,
          lastUserOpTime: '123',
          glossaries: [
            { k: 'LLM', v: '' },
            { k: 'LLMs', v: '' },
          ],
        },
        {
          id: 'custom-unit',
          author: 'self',
          name: 'qualification glossary',
          description: '',
          matches: ['*'],
          active: true,
          useTermNameAsDomain: false,
          lastUserOpTime: '123',
          glossaries: [{ k: 'nebula', v: '星云', tl: 'zh-CN' }],
          i18ns: { 'zh-CN': { name: 'qualification glossary' } },
        },
      ],
    };
    fs.writeFileSync(file, JSON.stringify(value));
    const sha256 = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const report = {
      completed: true,
      willQuit: true,
      checks: { entrySaved: true, entryEdited: true },
      glossarySnapshots: [{ stage: 'entry-saved', file, sha256 }],
    };
    const write = (name, object) =>
      fs.writeFileSync(path.join(directory, name), JSON.stringify(object));
    write('result.json', report);
    write('summary.json', { pass: true, stable: true, execution: { exitCode: 0, forced: false } });
    write('input.json', { unitFixture: true });
    assert.equal(readGlossaryFixture(file, repository).source.sha256, sha256);
    write('result.json', { ...report, completed: false });
    assert.throws(() => readGlossaryFixture(file, repository));
    write('result.json', report);
    fs.appendFileSync(file, ' ');
    assert.throws(() => readGlossaryFixture(file, repository));
    value.terms[1].glossaries[0].v = 'private data';
    fs.writeFileSync(file, JSON.stringify(value));
    assert.throws(() => readGlossaryFixture(file, repository));
    assert.throws(() => readGlossaryFixture(file, path.join(repository, 'elsewhere')));
  } finally {
    fs.rmSync(repository, { recursive: true, force: true });
  }
});
