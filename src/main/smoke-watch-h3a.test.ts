import { EventEmitter } from 'node:events';
import * as nodeFs from 'node:fs';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { FakeClock } from '../shared/watch/clock';
import { resolveWatchGate } from './smoke-watch-gate';
import { H3aRequestBudget, runH3aCampaign } from './smoke-watch-h3a-runner';
import {
  H3A_MANIFEST,
  H3A_MANIFEST_CONTENT_HASH,
  validateH3aManifest,
  validateH3aReport,
} from './smoke-watch-h3a';
import type {
  WatchIncomingLike,
  WatchRequestFactory,
  WatchRequestLike,
  WatchRequestOptions,
} from './watch/public-watch-http-client';

interface FsFailureObservation {
  operation: 'readFileSync' | 'writeFileSync' | 'renameSync';
  code: string | null;
  syscall: string | null;
  basenames: string[];
  recovered?: true;
}

const fsObserver = vi.hoisted(() => ({
  enabled: false,
  failures: [] as FsFailureObservation[],
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const sharing = new Map<string, { temporary: unknown; failures: FsFailureObservation[] }>();
  const observed = (
    operation: FsFailureObservation['operation'],
    args: unknown[],
    call: () => unknown,
  ): unknown => {
    const move = operation === 'renameSync' ? JSON.stringify(args.slice(0, 2)) : '';
    if (fsObserver.enabled && operation === 'writeFileSync') {
      for (const [key, previous] of sharing) {
        if (previous.temporary === args[0]) sharing.delete(key);
      }
    }
    try {
      const result = call();
      if (fsObserver.enabled && move) {
        for (const failure of sharing.get(move)?.failures ?? []) failure.recovered = true;
        sharing.delete(move);
      }
      return result;
    } catch (error) {
      if (fsObserver.enabled) {
        const shaped =
          typeof error === 'object' && error !== null
            ? (error as { code?: unknown; syscall?: unknown })
            : null;
        const pathArguments = operation === 'renameSync' ? args.slice(0, 2) : args.slice(0, 1);
        const failure: FsFailureObservation = {
          operation,
          code: typeof shaped?.code === 'string' ? shaped.code : null,
          syscall: typeof shaped?.syscall === 'string' ? shaped.syscall : null,
          basenames: pathArguments
            .filter((value): value is string => typeof value === 'string')
            .map((value) => (value.replaceAll('\\', '/').split('/').at(-1) ?? '').slice(0, 128)),
        };
        fsObserver.failures.push(failure);
        if (
          process.platform === 'win32' &&
          move &&
          (failure.code === 'EPERM' || failure.code === 'EBUSY') &&
          failure.basenames[0] === `${failure.basenames[1]}.${process.pid}.tmp`
        ) {
          sharing.set(move, {
            temporary: args[0],
            failures: [...(sharing.get(move)?.failures ?? []), failure],
          });
        }
      }
      throw error;
    }
  };
  return {
    ...actual,
    readFileSync: (...args: unknown[]) =>
      observed('readFileSync', args, () => Reflect.apply(actual.readFileSync, actual, args)),
    writeFileSync: (...args: unknown[]) =>
      observed('writeFileSync', args, () => Reflect.apply(actual.writeFileSync, actual, args)),
    renameSync: (...args: unknown[]) =>
      observed('renameSync', args, () => Reflect.apply(actual.renameSync, actual, args)),
  };
});

class H3aFakeIncoming extends EventEmitter implements WatchIncomingLike {
  statusCode = 200;
  statusMessage = 'OK';
  headers: Record<string, string | string[] | undefined> = {};
  private closed = false;

  resume(): void {
    this.closeOnce();
  }

  destroy(): void {
    this.closeOnce();
  }

  closeOnce(): void {
    if (this.closed) return;
    this.closed = true;
    queueMicrotask(() => this.emit('close'));
  }
}

class H3aFakeRequest extends EventEmitter implements WatchRequestLike {
  private closed = false;
  constructor(private readonly respond: () => void) {
    super();
  }

  setTimeout(): unknown {
    return this;
  }

  end(): void {
    queueMicrotask(this.respond);
  }

  abort(): void {
    this.closeOnce();
  }

  destroy(): void {
    this.closeOnce();
  }

  closeOnce(): void {
    if (this.closed) return;
    this.closed = true;
    queueMicrotask(() => this.emit('close'));
  }
}

class H3aDelayedCloseRequest extends EventEmitter implements WatchRequestLike {
  destroyed = false;
  writableEnded = false;
  private closed = false;

  constructor(
    private readonly closeDelayMs: number | null,
    private readonly terminal: 'timeout' | 'error' = 'timeout',
  ) {
    super();
  }

  setTimeout(): unknown {
    return this;
  }

  end(): void {
    this.writableEnded = true;
    queueMicrotask(() => {
      if (this.terminal === 'timeout') this.emit('timeout');
      else
        this.emit('error', Object.assign(new Error('offline unavailable'), { code: 'EOFFLINE' }));
    });
  }

  abort(): void {
    this.destroy();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.closeDelayMs === null) return;
    setTimeout(() => {
      if (this.closed) return;
      this.closed = true;
      this.emit('error', Object.assign(new Error('offline close'), { code: 'EOFFLINE' }));
      this.emit('close');
    }, this.closeDelayMs);
  }
}

class H3aObservedRequest extends EventEmitter implements WatchRequestLike {
  destroyed = false;
  writableEnded = false;

  setTimeout(): unknown {
    return this;
  }

  end(): void {
    this.writableEnded = true;
  }

  abort(): void {
    this.destroyed = true;
  }

  destroy(): void {
    this.destroyed = true;
  }
}

function makeOfflineProductTransport(
  config: { changeOnSecond?: boolean } = {},
): WatchRequestFactory {
  const rssV1 =
    '<?xml version="1.0"?><rss version="2.0"><channel><title>Stable</title>' +
    '<link>https://feeds.bbci.co.uk/</link><description>Stable</description>' +
    '<item><guid>one</guid><title>Item</title><link>https://feeds.bbci.co.uk/one</link></item>' +
    '</channel></rss>';
  const rssV2 = rssV1.replace(
    '</channel>',
    '<item><guid>two</guid><title>Second item</title>' +
      '<link>https://feeds.bbci.co.uk/two</link></item></channel>',
  );
  const pageV1 =
    '<!doctype html><html><head><title>Stable</title></head>' +
    '<body><main><h1>Stable page</h1><p>This page stays unchanged for qualification.</p></main></body></html>';
  const pageV2 = pageV1
    .replace('Stable page', 'Changed page')
    .replace(
      'This page stays unchanged for qualification.',
      'This page now contains a second, materially different qualification paragraph.',
    );
  const targetCounts = new Map<string, number>();
  return (requestOptions: WatchRequestOptions): WatchRequestLike => {
    const request = new H3aFakeRequest(() => {
      const response = new H3aFakeIncoming();
      const isRobots = requestOptions.path === '/robots.txt';
      const isFailure = requestOptions.hostname === 'httpbin.org';
      const isPage = requestOptions.hostname === 'example.com';
      const targetCount = isRobots ? 0 : (targetCounts.get(requestOptions.hostname) ?? 0) + 1;
      if (!isRobots) targetCounts.set(requestOptions.hostname, targetCount);
      const changed = config.changeOnSecond === true && targetCount === 2 && !isFailure;
      const hasValidator = Object.keys(requestOptions.headers).some(
        (key) => key.toLowerCase() === 'if-none-match',
      );
      response.statusCode = isRobots ? 404 : isFailure ? 503 : hasValidator && !changed ? 304 : 200;
      response.statusMessage = response.statusCode === 200 ? 'OK' : 'Response';
      response.headers =
        isRobots || isFailure || (hasValidator && !changed)
          ? {}
          : {
              'content-type': isPage
                ? 'text/html; charset=utf-8'
                : 'application/rss+xml; charset=utf-8',
              etag: changed ? '"h3a-changed"' : '"h3a-stable"',
            };
      request.emit('response', response);
      const body =
        isRobots || isFailure || (hasValidator && !changed)
          ? ''
          : isPage
            ? changed
              ? pageV2
              : pageV1
            : changed
              ? rssV2
              : rssV1;
      if (body !== '') response.emit('data', Buffer.from(body, 'utf8'));
      response.emit('end');
      response.closeOnce();
      request.closeOnce();
    });
    return request;
  };
}

describe('H3a public product qualification', () => {
  it('冻结三类目标、唯一替补、逐候选预算与总预算', () => {
    expect(validateH3aManifest(H3A_MANIFEST)).toEqual([]);
    expect(H3A_MANIFEST_CONTENT_HASH).toMatch(/^[0-9a-f]{64}$/);
    expect(H3A_MANIFEST.totalMaxRequests).toBe(64);
    expect(H3A_MANIFEST.scenarios.map((scenario) => scenario.kind)).toEqual([
      'rss-or-atom',
      'public-page-no-feed',
      'network-failure',
    ]);
    expect(H3A_MANIFEST.scenarios.map((scenario) => scenario.candidates.length)).toEqual([2, 2, 2]);
    expect(
      H3A_MANIFEST.scenarios.flatMap((scenario) => scenario.candidates).map((c) => c.maxRequests),
    ).toEqual([12, 12, 12, 12, 8, 8]);
  });

  it('专用 main-only 门控从属于 smoke，并与全部 live/set-check 门互斥', () => {
    expect(resolveWatchGate({ h3a: '1' }).ok).toBe(false);
    expect(resolveWatchGate({ smoke: '1', h3a: '1' })).toEqual({ ok: true, mode: 'h3a' });
    expect(resolveWatchGate({ smoke: '1', h3a: 'yes' }).ok).toBe(false);
    expect(resolveWatchGate({ smoke: '1', h3a: '1', liveWatch: '1' }).ok).toBe(false);
    expect(resolveWatchGate({ smoke: '1', h3a: '1', liveProvider: '1' }).ok).toBe(false);
    expect(resolveWatchGate({ smoke: '1', h3a: '1', watchSmoke: 'set' }).ok).toBe(false);
    expect(resolveWatchGate({ smoke: '1', h3a: '1', sessionSmoke: 'check' }).ok).toBe(false);
    expect(resolveWatchGate({ smoke: '1', h3a: '1', sourcesSmoke: 'set' }).ok).toBe(false);
    expect(resolveWatchGate({ smoke: '1', h3a: '1', sourcesUiSmoke: 'check' }).ok).toBe(false);
    expect(resolveWatchGate({ smoke: '1', h3a: '1', researchSmoke: 'set' }).ok).toBe(false);
  });

  it('200 或 parser-only 结果不能冒充产品全链路资格', () => {
    expect(
      validateH3aReport({
        schemaVersion: 1,
        candidateSha: 'a'.repeat(40),
        buildHash: 'b'.repeat(64),
        manifestHash: H3A_MANIFEST_CONTENT_HASH,
        mode: 'production-preview',
        startedAt: '2026-09-06T00:00:00.000Z',
        finishedAt: '2026-09-06T00:00:01.000Z',
        fatalErrorCode: null,
        scenarios: [],
        requests: {
          beforeCount: 0,
          campaignCount: 0,
          actualCount: 0,
          rejectedCount: 0,
          perCandidateCounts: {
            'rss-primary': 0,
            'rss-fallback': 0,
            'page-primary': 0,
            'page-fallback': 0,
            'failure-primary': 0,
            'failure-fallback': 0,
          },
          historicalReceipts: [],
          workflowLedgerHash: 'c'.repeat(64),
          entries: [],
        },
        cleanup: {
          coordinatorActive: 0,
          coordinatorPending: 0,
          schedulerStopped: true,
          hostGateEntries: 0,
          openRequests: 0,
          openResponses: 0,
          robotsCleared: true,
          watchRepositoryClosed: true,
          sourceServiceClosed: true,
          rootRemoved: true,
          idempotentDispose: true,
          errorCodes: [],
        },
      }),
    ).toContain('三类真实产品场景必须各有一个合格结果');
  });

  it('预算在 max+1 原生 request 创建前 fail-closed，并持久保存计数', () => {
    const evidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-budget-evidence-'));
    let nativeCalls = 0;
    try {
      const budget = new H3aRequestBudget({
        evidenceDir,
        candidateSha: 'a'.repeat(40),
        buildHash: 'b'.repeat(64),
        request: () => {
          nativeCalls += 1;
          return new H3aFakeRequest(() => undefined);
        },
      });
      budget.setContext({
        scenarioId: 'h3a-rss',
        candidateId: 'rss-primary',
        phase: 'first',
      });
      const requestOptions: WatchRequestOptions = {
        method: 'GET',
        protocol: 'https:',
        hostname: 'feeds.bbci.co.uk',
        port: 443,
        path: '/news/rss.xml',
        headers: {},
        lookup: () => undefined,
      };
      for (let index = 0; index < 12; index += 1) budget.factory(requestOptions);
      expect(() => budget.factory(requestOptions)).toThrow('请求预算已耗尽');
      expect(nativeCalls).toBe(12);
      expect(budget.snapshot.actualCount).toBe(12);
      expect(budget.snapshot.rejectedCount).toBe(1);
    } finally {
      rmSync(evidenceDir, { recursive: true, force: true });
    }
  });

  it('重启同一冻结 campaign 时沿用已闭合 ledger，物理计数与 ordinal 不重置', async () => {
    const evidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-resume-evidence-'));
    const requestOptions: WatchRequestOptions = {
      method: 'GET',
      protocol: 'https:',
      hostname: 'feeds.bbci.co.uk',
      port: 443,
      path: '/news/rss.xml',
      headers: {},
      lookup: () => undefined,
    };
    try {
      const firstBudget = new H3aRequestBudget({
        evidenceDir,
        candidateSha: 'a'.repeat(40),
        buildHash: 'b'.repeat(64),
        request: () => new H3aFakeRequest(() => undefined),
      });
      firstBudget.setContext({
        scenarioId: 'h3a-rss',
        candidateId: 'rss-primary',
        phase: 'first',
      });
      (firstBudget.factory(requestOptions) as H3aFakeRequest).closeOnce();
      await Promise.resolve();

      const resumedBudget = new H3aRequestBudget({
        evidenceDir,
        candidateSha: 'a'.repeat(40),
        buildHash: 'b'.repeat(64),
        request: () => new H3aFakeRequest(() => undefined),
      });
      resumedBudget.setContext({
        scenarioId: 'h3a-rss',
        candidateId: 'rss-primary',
        phase: 'second',
      });
      (resumedBudget.factory(requestOptions) as H3aFakeRequest).closeOnce();
      await Promise.resolve();

      expect(resumedBudget.snapshot).toMatchObject({ actualCount: 2, rejectedCount: 0 });
      expect(
        resumedBudget.snapshot.entries.map((entry) => [entry.ordinal, entry.totalOrdinal]),
      ).toEqual([
        [1, 1],
        [2, 2],
      ]);
    } finally {
      rmSync(evidenceDir, { recursive: true, force: true });
    }
  });

  it('不同 candidate/build/evidenceDir 共用 workflow usage，累计计数与逐候选 ordinal 不重置', async () => {
    const workflowDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-workflow-'));
    const firstEvidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-generation-a-'));
    const secondEvidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-generation-b-'));
    const requestOptions: WatchRequestOptions = {
      method: 'GET',
      protocol: 'https:',
      hostname: 'feeds.bbci.co.uk',
      port: 443,
      path: '/robots.txt',
      headers: {},
      lookup: () => undefined,
    };
    try {
      const firstOptions = {
        evidenceDir: firstEvidenceDir,
        workflowDir,
        historicalReceipts: [],
        candidateSha: 'a'.repeat(40),
        buildHash: 'b'.repeat(64),
        request: () => new H3aFakeRequest(() => undefined),
      };
      const first = new H3aRequestBudget(firstOptions);
      first.setContext({ scenarioId: 'h3a-rss', candidateId: 'rss-primary', phase: 'first' });
      (first.factory(requestOptions) as H3aFakeRequest).closeOnce();
      await Promise.resolve();

      const secondOptions = {
        evidenceDir: secondEvidenceDir,
        workflowDir,
        historicalReceipts: [],
        candidateSha: 'c'.repeat(40),
        buildHash: 'd'.repeat(64),
        request: () => new H3aFakeRequest(() => undefined),
      };
      const second = new H3aRequestBudget(secondOptions);
      expect(second.snapshot.actualCount).toBe(1);
      second.setContext({ scenarioId: 'h3a-rss', candidateId: 'rss-primary', phase: 'first' });
      (second.factory(requestOptions) as H3aFakeRequest).closeOnce();
      await Promise.resolve();

      expect(second.snapshot.actualCount).toBe(2);
      expect(second.snapshot.entries[0]).toMatchObject({ ordinal: 2, totalOrdinal: 2 });
    } finally {
      rmSync(firstEvidenceDir, { recursive: true, force: true });
      rmSync(secondEvidenceDir, { recursive: true, force: true });
      rmSync(workflowDir, { recursive: true, force: true });
    }
  });

  it.each(['response-first', 'request-first'] as const)(
    'transport close barrier 等待 request/response 分别闭合并记录业务终态诊断：%s',
    async (order) => {
      const evidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-close-order-'));
      try {
        const request = new H3aObservedRequest();
        const budget = new H3aRequestBudget({
          evidenceDir,
          candidateSha: 'a'.repeat(40),
          buildHash: 'b'.repeat(64),
          request: () => request,
        });
        budget.setContext({ scenarioId: 'h3a-rss', candidateId: 'rss-primary', phase: 'first' });
        budget.factory({
          method: 'GET',
          protocol: 'https:',
          hostname: 'feeds.bbci.co.uk',
          port: 443,
          path: '/news/rss.xml',
          headers: {},
          lookup: () => undefined,
        });
        request.end();
        request.destroyed = true;
        const response = new H3aFakeIncoming();
        request.emit('response', response);
        budget.markBusinessSettled(0);
        let settled = false;
        const barrier = budget.waitForTransportClose(0, performance.now() + 1_000).then((value) => {
          settled = true;
          return value;
        });
        if (order === 'response-first') response.emit('close');
        else request.emit('close');
        await Promise.resolve();
        expect(settled).toBe(false);
        if (order === 'response-first') request.emit('close');
        else response.emit('close');
        expect(await barrier).toBe(true);

        const entry = budget.snapshot.entries[0]!;
        expect(entry).toMatchObject({
          statusCode: 200,
          businessSettledAt: expect.any(String),
          requestDestroyedAtBusinessEnd: true,
          requestWritableEndedAtBusinessEnd: true,
          requestClosed: true,
          requestClosedAt: expect.any(String),
          responseClosed: true,
          responseClosedAt: expect.any(String),
        });
        const firstRequestClosedAt = entry.requestClosedAt;
        const firstResponseClosedAt = entry.responseClosedAt;
        request.emit('close');
        response.emit('close');
        expect(budget.snapshot.entries[0]).toMatchObject({
          requestClosedAt: firstRequestClosedAt,
          responseClosedAt: firstResponseClosedAt,
        });
      } finally {
        rmSync(evidenceDir, { recursive: true, force: true });
      }
    },
  );

  it.each([
    { label: '截止前', closeAt: 1_999, expected: true },
    { label: '恰到截止', closeAt: 2_000, expected: false },
    { label: '截止后且 timer 尚未回调', closeAt: 2_001, expected: false },
  ] as const)('transport close 只能在原绝对截止前完成：$label', async ({ closeAt, expected }) => {
    const evidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-close-deadline-'));
    let monotonicNow = 1_000;
    const performanceNow = vi.spyOn(performance, 'now').mockImplementation(() => monotonicNow);
    const clearTimer = vi.spyOn(globalThis, 'clearTimeout');
    try {
      const request = new H3aObservedRequest();
      const budget = new H3aRequestBudget({
        evidenceDir,
        candidateSha: 'a'.repeat(40),
        buildHash: 'b'.repeat(64),
        request: () => request,
      });
      budget.setContext({ scenarioId: 'h3a-rss', candidateId: 'rss-primary', phase: 'first' });
      budget.factory({
        method: 'GET',
        protocol: 'https:',
        hostname: 'feeds.bbci.co.uk',
        port: 443,
        path: '/news/rss.xml',
        headers: {},
        lookup: () => undefined,
      });
      request.end();
      request.destroyed = true;
      const response = new H3aFakeIncoming();
      request.emit('response', response);
      budget.markBusinessSettled(0);

      const barrier = budget.waitForTransportClose(0, 2_000, () => {
        monotonicNow = closeAt;
        response.emit('close');
        request.emit('close');
      });

      await expect(barrier).resolves.toBe(expected);
      expect(clearTimer).toHaveBeenCalledTimes(1);
      expect(budget.snapshot.entries[0]).toMatchObject({
        requestClosed: true,
        responseClosed: true,
      });
    } finally {
      performanceNow.mockRestore();
      clearTimer.mockRestore();
      rmSync(evidenceDir, { recursive: true, force: true });
    }
  });

  it('截止点调用即使 transport 已闭合也按 remaining <= 0 拒绝', async () => {
    const evidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-preclosed-deadline-'));
    let monotonicNow = 1_999;
    const performanceNow = vi.spyOn(performance, 'now').mockImplementation(() => monotonicNow);
    try {
      const request = new H3aObservedRequest();
      const budget = new H3aRequestBudget({
        evidenceDir,
        candidateSha: 'a'.repeat(40),
        buildHash: 'b'.repeat(64),
        request: () => request,
      });
      budget.setContext({ scenarioId: 'h3a-rss', candidateId: 'rss-primary', phase: 'first' });
      budget.factory({
        method: 'GET',
        protocol: 'https:',
        hostname: 'feeds.bbci.co.uk',
        port: 443,
        path: '/news/rss.xml',
        headers: {},
        lookup: () => undefined,
      });
      const response = new H3aFakeIncoming();
      request.emit('response', response);
      response.emit('close');
      request.emit('close');
      monotonicNow = 2_000;

      await expect(budget.waitForTransportClose(0, 2_000)).resolves.toBe(false);
    } finally {
      performanceNow.mockRestore();
      rmSync(evidenceDir, { recursive: true, force: true });
    }
  });

  it('observer 持久化失败由 barrier 受控抛出且 listener 不产生 uncaught exception', async () => {
    const evidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-observer-write-'));
    const request = new H3aObservedRequest();
    const budget = new H3aRequestBudget({
      evidenceDir,
      candidateSha: 'a'.repeat(40),
      buildHash: 'b'.repeat(64),
      request: () => request,
    });
    budget.setContext({ scenarioId: 'h3a-rss', candidateId: 'rss-primary', phase: 'first' });
    budget.factory({
      method: 'GET',
      protocol: 'https:',
      hostname: 'feeds.bbci.co.uk',
      port: 443,
      path: '/robots.txt',
      headers: {},
      lookup: () => undefined,
    });
    budget.markBusinessSettled(0);
    rmSync(evidenceDir, { recursive: true, force: true });
    expect(() => request.emit('close')).not.toThrow();
    await expect(budget.waitForTransportClose(0, performance.now() + 100)).rejects.toMatchObject({
      code: 'EVIDENCE_WRITE_FAILED',
    });
  });

  it('业务终态后等待实际 close，再把普通站点失败交给唯一替补', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-delayed-close-'));
    const evidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-delayed-close-evidence-'));
    const clock = new FakeClock(Date.parse('2026-09-06T00:00:00.000Z'));
    try {
      const result = await runH3aCampaign({
        candidateSha: 'a'.repeat(40),
        buildHash: 'b'.repeat(64),
        rootDir,
        evidenceDir,
        mode: 'production-preview',
        clock,
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        request: () => new H3aDelayedCloseRequest(30),
        onPoll: async () => {
          clock.advanceBy(5_000);
          await Promise.resolve();
        },
        maxCandidateMs: 1_000,
      });

      expect(result.report.fatalErrorCode).toBeNull();
      expect(result.report.requests.actualCount).toBe(6);
      expect(result.report.requests.entries.every((entry) => entry.requestClosed)).toBe(true);
      expect(
        result.report.requests.entries.every(
          (entry) =>
            (entry as unknown as { businessSettledAt?: string }).businessSettledAt !== undefined,
        ),
      ).toBe(true);
      expect(result.report.cleanup.openRequests).toBe(0);
      expect(result.report.scenarios[0]!.candidates.map((candidate) => candidate.result)).toEqual([
        'site-failure',
        'site-failure',
      ]);
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
      rmSync(evidenceDir, { recursive: true, force: true });
    }
  });

  it('实际 close 永不到达时在原 candidate 截止阻断替补和额外请求', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-never-close-'));
    const evidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-never-close-evidence-'));
    const clock = new FakeClock(Date.parse('2026-09-06T00:00:00.000Z'));
    const candidateStartedAtMono = 1_000;
    let monotonicNow = candidateStartedAtMono;
    const performanceNow = vi.spyOn(performance, 'now').mockImplementation(() => monotonicNow);
    const waitForTransportClose = H3aRequestBudget.prototype.waitForTransportClose;
    const observedDeadlines: number[] = [];
    const transportClose = vi
      .spyOn(H3aRequestBudget.prototype, 'waitForTransportClose')
      .mockImplementation(function (
        this: H3aRequestBudget,
        afterTotalOrdinal,
        deadlineMono,
        onWait,
      ) {
        observedDeadlines.push(deadlineMono);
        monotonicNow = deadlineMono;
        return waitForTransportClose.call(this, afterTotalOrdinal, deadlineMono, onWait);
      });
    try {
      const result = await runH3aCampaign({
        candidateSha: 'a'.repeat(40),
        buildHash: 'b'.repeat(64),
        rootDir,
        evidenceDir,
        mode: 'production-preview',
        clock,
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        request: () => new H3aDelayedCloseRequest(null),
        onPoll: async () => {
          clock.advanceBy(5_000);
          await Promise.resolve();
        },
        maxCandidateMs: 100,
      });

      expect(result.report.fatalErrorCode).toBe('TRANSPORT_CLOSE_TIMEOUT');
      expect(result.report.requests.campaignCount).toBe(1);
      expect(result.report.requests.entries).toHaveLength(1);
      expect(result.report.requests.entries[0]).toMatchObject({
        totalOrdinal: 1,
        candidateId: 'rss-primary',
        phase: 'first',
      });
      expect(observedDeadlines.length).toBeGreaterThan(0);
      expect(observedDeadlines.every((deadline) => deadline === candidateStartedAtMono + 100)).toBe(
        true,
      );
      expect(result.report.scenarios[0]!.candidates[1]).toMatchObject({
        attempted: false,
        result: 'not-needed',
      });
      expect(result.report.cleanup.openRequests).toBe(1);
    } finally {
      transportClose.mockRestore();
      performanceNow.mockRestore();
      rmSync(rootDir, { recursive: true, force: true });
      rmSync(evidenceDir, { recursive: true, force: true });
    }
  });

  it('离线受控 transport 仍须经过真实 Source→Coordinator→Acquisition→Processing 两次链路', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-offline-'));
    const evidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-offline-evidence-'));
    const clock = new FakeClock(Date.parse('2026-09-06T00:00:00.000Z'));
    let completed = false;
    fsObserver.enabled = true;
    fsObserver.failures.length = 0;
    try {
      const result = await runH3aCampaign({
        candidateSha: 'a'.repeat(40),
        buildHash: 'b'.repeat(64),
        rootDir,
        evidenceDir,
        mode: 'production-preview',
        clock,
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        request: makeOfflineProductTransport(),
        onPoll: async () => {
          clock.advanceBy(5_000);
          await Promise.resolve();
        },
        maxCandidateMs: 15_000,
      });
      const failureDiagnostic = JSON.stringify(fsObserver.failures);
      expect(
        fsObserver.failures.filter((failure) => !failure.recovered),
        `安全文件系统失败诊断：${failureDiagnostic}`,
      ).toEqual([]);
      expect(result.validationErrors, `安全文件系统失败诊断：${failureDiagnostic}`).toEqual([]);
      expect(result.report.scenarios.map((scenario) => scenario.result)).toEqual([
        'pass',
        'pass',
        'pass',
      ]);
      expect(result.report.scenarios[0]!.candidates[0]!.firstRun?.outcomeKind).toBe(
        'baseline-established',
      );
      expect(result.report.scenarios[0]!.candidates[0]!.secondRun?.outcomeKind).toBe('unchanged');
      const rss = result.report.scenarios[0]!.candidates[0]!;
      const page = result.report.scenarios[1]!.candidates[0]!;
      const failure = result.report.scenarios[2]!.candidates[0]!;
      expect(rss).toMatchObject({
        baselineBeforeVersion: null,
        baselineAfterFirstVersion: 1,
        baselineAfterSecondVersion: 1,
        baselineContentChangedOnSecond: false,
        eventCount: 0,
        notificationCount: 0,
      });
      expect(rss.auditReasonCodes).toEqual(
        expect.arrayContaining(['baseline-established', 'unchanged']),
      );
      expect(page).toMatchObject({
        baselineBeforeVersion: null,
        baselineAfterFirstVersion: 1,
        baselineAfterSecondVersion: 1,
        baselineAfterFirstValidatorsPresent: false,
        baselineAfterSecondValidatorsPresent: false,
        baselineContentChangedOnSecond: false,
        eventCount: 0,
        notificationCount: 0,
        noFeedCandidateCount: 0,
      });
      expect(failure).toMatchObject({
        baselineBeforeVersion: null,
        baselineAfterFirstVersion: null,
        baselineAfterSecondVersion: null,
        firstRun: { outcomeKind: 'failed', healthCode: 'unavailable' },
        secondRun: null,
        eventCount: 0,
        typedEvidenceCount: 0,
        notificationCount: 0,
      });
      expect(failure.backoffUntil).not.toBeNull();
      for (const scenario of result.report.scenarios) {
        expect(scenario.candidates[0]!.attempted).toBe(true);
        expect(scenario.candidates[0]!.result).toBe('pass');
        expect(scenario.candidates[1]).toMatchObject({ attempted: false, result: 'not-needed' });
      }
      expect(result.report.requests.actualCount).toBe(9);
      expect(result.report.requests.beforeCount).toBe(0);
      expect(result.report.requests.campaignCount).toBe(9);
      expect(result.report.requests.rejectedCount).toBe(0);
      expect(result.report.requests.entries.every((entry) => entry.requestClosed)).toBe(true);
      expect(
        result.report.requests.entries
          .filter((entry) => entry.candidateId === 'rss-primary' && entry.purposeClass === 'target')
          .map((entry) => [entry.phase, entry.statusCode, entry.conditionalRequest]),
      ).toEqual([
        ['first', 200, false],
        ['second', 304, true],
      ]);
      expect(
        result.report.requests.entries
          .filter(
            (entry) => entry.candidateId === 'page-primary' && entry.purposeClass === 'target',
          )
          .map((entry) => [entry.phase, entry.statusCode, entry.conditionalRequest]),
      ).toEqual([
        ['first', 200, false],
        ['second', 200, false],
      ]);
      expect(
        result.report.requests.entries.filter(
          (entry) =>
            entry.candidateId === 'failure-primary' &&
            entry.purposeClass === 'target' &&
            entry.statusCode === 503,
        ),
      ).toHaveLength(2);
      expect(result.report.cleanup).toMatchObject({
        coordinatorActive: 0,
        coordinatorPending: 0,
        schedulerStopped: true,
        hostGateEntries: 0,
        openRequests: 0,
        openResponses: 0,
        rootRemoved: true,
        idempotentDispose: true,
        errorCodes: [],
      });
      expect(readFileSync(result.reportPath, 'utf8')).not.toContain('Stable page');
      expect(readFileSync(result.ledgerPath, 'utf8')).not.toContain('Stable page');

      const replay = await runH3aCampaign({
        candidateSha: 'a'.repeat(40),
        buildHash: 'b'.repeat(64),
        rootDir,
        evidenceDir,
        mode: 'production-preview',
        clock,
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        request: makeOfflineProductTransport(),
        onPoll: async () => {
          clock.advanceBy(5_000);
          await Promise.resolve();
        },
        maxCandidateMs: 15_000,
      });
      expect(replay.validationErrors).toEqual([]);
      expect(replay.report.requests).toMatchObject({
        beforeCount: 9,
        campaignCount: 9,
        actualCount: 18,
        rejectedCount: 0,
      });
      expect(replay.reportPath).not.toBe(result.reportPath);
      const evidenceFiles = readdirSync(evidenceDir);
      expect(evidenceFiles.filter((file) => file.startsWith('campaign-start-'))).toHaveLength(2);
      expect(evidenceFiles.filter((file) => file.startsWith('report-'))).toHaveLength(2);
      completed = true;
    } finally {
      fsObserver.enabled = false;
      if (completed) {
        rmSync(rootDir, { recursive: true, force: true });
        rmSync(evidenceDir, { recursive: true, force: true });
      }
    }
  });

  it('完整合格 fixture 必须保持 RSS、Page、Failure 三种冻结身份各一次', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-report-identities-'));
    const evidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-report-identities-evidence-'));
    const clock = new FakeClock(Date.parse('2026-09-06T00:00:00.000Z'));
    let completed = false;
    fsObserver.enabled = true;
    fsObserver.failures.length = 0;
    try {
      const controlledSource = join(evidenceDir, 'controlled-missing.tmp');
      const controlledTarget = join(evidenceDir, 'controlled-target.json');
      expect(() => nodeFs.renameSync(controlledSource, controlledTarget)).toThrow();
      expect(fsObserver.failures).toEqual([
        {
          operation: 'renameSync',
          code: 'ENOENT',
          syscall: 'rename',
          basenames: ['controlled-missing.tmp', 'controlled-target.json'],
        },
      ]);
      fsObserver.failures.length = 0;

      const result = await runH3aCampaign({
        candidateSha: 'a'.repeat(40),
        buildHash: 'b'.repeat(64),
        rootDir,
        evidenceDir,
        mode: 'production-preview',
        clock,
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        request: makeOfflineProductTransport(),
        onPoll: async () => {
          clock.advanceBy(5_000);
          await Promise.resolve();
        },
        maxCandidateMs: 15_000,
      });
      const valid = result.report;
      const validateMutation = (mutate: (report: typeof valid) => void): string[] => {
        const report = structuredClone(valid);
        mutate(report);
        return validateH3aReport(report);
      };
      const identityError = '三类真实产品场景必须各有一个合格结果';

      const failureDiagnostic = JSON.stringify(fsObserver.failures);
      expect(
        fsObserver.failures.filter((failure) => !failure.recovered),
        `安全文件系统失败诊断：${failureDiagnostic}`,
      ).toEqual([]);
      expect(validateH3aReport(valid), `安全文件系统失败诊断：${failureDiagnostic}`).toEqual([]);
      expect(
        validateMutation((report) => {
          report.scenarios[0] = structuredClone(report.scenarios[1]!);
        }),
      ).toContain(identityError);
      expect(
        validateMutation((report) => {
          const page = structuredClone(report.scenarios[1]!);
          report.scenarios = [structuredClone(page), structuredClone(page), structuredClone(page)];
        }),
      ).toContain(identityError);
      expect(
        validateMutation((report) => {
          const failure = structuredClone(report.scenarios[2]!);
          report.scenarios = [
            structuredClone(failure),
            structuredClone(failure),
            structuredClone(failure),
          ];
        }),
      ).toContain(identityError);
      expect(
        validateMutation((report) => {
          report.scenarios = report.scenarios.slice(0, 2);
        }),
      ).toContain(identityError);
      expect(
        validateMutation((report) => {
          report.scenarios.push(structuredClone(report.scenarios[0]!));
        }),
      ).toContain(identityError);
      expect(
        validateMutation((report) => {
          report.scenarios[0]!.scenarioId = 'h3a-unknown';
        }),
      ).toContain(identityError);
      expect(
        validateMutation((report) => {
          report.scenarios[0]!.kind = 'public-page-no-feed';
        }),
      ).toContain(identityError);
      expect(
        validateMutation((report) => {
          report.scenarios.reverse();
        }),
      ).toContain(identityError);

      expect(
        validateMutation((report) => {
          report.scenarios[0]!.candidates[0]!.result = 'site-failure';
        }),
      ).toContain('h3a-rss 缺少唯一通过候选');
      expect(
        validateMutation((report) => {
          report.scenarios[1]!.candidates[0]!.baselineAfterFirstValidatorsPresent = true;
        }),
      ).toContain('page-primary Page Baseline validator 未保持 null');
      expect(
        validateMutation((report) => {
          report.scenarios[2]!.candidates[0]!.backoffUntil = null;
        }),
      ).toContain('failure-primary 未证明真实失败分类、退避、Baseline/Event 不变量');
      expect(
        validateMutation((report) => {
          const entry = report.requests.entries.find(
            (item) => item.totalOrdinal > report.requests.beforeCount,
          )!;
          entry.requestClosed = false;
          entry.requestClosedAt = null;
        }),
      ).toContain('rss-primary 存在未闭合 request/response');
      expect(
        validateH3aReport(
          Object.assign(structuredClone(valid), { reportKind: 'feed-budget-diagnostic' as const }),
        ),
      ).toEqual(['单次 Feed 预算诊断报告不能作为 H3a 三门资格报告']);
      completed = true;
    } finally {
      fsObserver.enabled = false;
      rmSync(rootDir, { recursive: true, force: true });
      if (completed) rmSync(evidenceDir, { recursive: true, force: true });
    }
  });

  it('完整产品报告把前代 usage 与本代 transport 证据分离并保持累计限额', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-inherited-run-'));
    const evidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-inherited-evidence-'));
    const previousEvidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-inherited-previous-'));
    const workflowDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-inherited-workflow-'));
    const clock = new FakeClock(Date.parse('2026-09-06T00:00:00.000Z'));
    try {
      const previous = new H3aRequestBudget({
        evidenceDir: previousEvidenceDir,
        workflowDir,
        historicalReceipts: [],
        candidateSha: '1'.repeat(40),
        buildHash: '2'.repeat(64),
        request: () => new H3aFakeRequest(() => undefined),
      });
      previous.setContext({ scenarioId: 'h3a-rss', candidateId: 'rss-primary', phase: 'first' });
      const previousRequest = previous.factory({
        method: 'GET',
        protocol: 'https:',
        hostname: 'feeds.bbci.co.uk',
        port: 443,
        path: '/robots.txt',
        headers: {},
        lookup: () => undefined,
      });
      (previousRequest as H3aFakeRequest).closeOnce();
      await Promise.resolve();

      const result = await runH3aCampaign({
        candidateSha: 'a'.repeat(40),
        buildHash: 'b'.repeat(64),
        rootDir,
        evidenceDir,
        workflowDir,
        historicalUsageSources: [],
        mode: 'production-preview',
        clock,
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        request: makeOfflineProductTransport(),
        onPoll: async () => {
          clock.advanceBy(5_000);
          await Promise.resolve();
        },
        maxCandidateMs: 15_000,
      });

      expect(result.validationErrors).toEqual([]);
      expect(result.report.requests).toMatchObject({
        beforeCount: 1,
        campaignCount: 9,
        actualCount: 10,
        rejectedCount: 0,
        perCandidateCounts: {
          'rss-primary': 4,
          'rss-fallback': 0,
          'page-primary': 3,
          'page-fallback': 0,
          'failure-primary': 3,
          'failure-fallback': 0,
        },
        historicalReceipts: [],
      });
      expect(result.report.requests.entries).toHaveLength(9);
      expect(result.report.requests.entries.map((entry) => entry.totalOrdinal)).toEqual([
        2, 3, 4, 5, 6, 7, 8, 9, 10,
      ]);
      expect(result.report.cleanup).toMatchObject({ openRequests: 0, openResponses: 0 });
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
      rmSync(evidenceDir, { recursive: true, force: true });
      rmSync(previousEvidenceDir, { recursive: true, force: true });
      rmSync(workflowDir, { recursive: true, force: true });
    }
  });

  it('第二次合法变化必须从 Processing 同事务产生 typed old/new Evidence 与 Baseline v2', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-change-'));
    const evidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-change-evidence-'));
    const clock = new FakeClock(Date.parse('2026-09-06T00:00:00.000Z'));
    try {
      const result = await runH3aCampaign({
        candidateSha: 'c'.repeat(40),
        buildHash: 'd'.repeat(64),
        rootDir,
        evidenceDir,
        mode: 'production-preview',
        clock,
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        request: makeOfflineProductTransport({ changeOnSecond: true }),
        onPoll: async () => {
          clock.advanceBy(5_000);
          await Promise.resolve();
        },
        maxCandidateMs: 15_000,
      });

      const changedRss = result.report.scenarios[0]!.candidates[0]!;
      expect({
        firstStatus: changedRss.firstRun?.httpStatus,
        secondStatus: changedRss.secondRun?.httpStatus,
        firstValidators: changedRss.baselineAfterFirstValidatorsPresent,
        secondValidators: changedRss.baselineAfterSecondValidatorsPresent,
        conditional: result.report.requests.entries.some(
          (entry) =>
            entry.candidateId === 'rss-primary' &&
            entry.phase === 'second' &&
            entry.purposeClass === 'target' &&
            entry.conditionalRequest,
        ),
      }).toEqual({
        firstStatus: 200,
        secondStatus: 200,
        firstValidators: true,
        secondValidators: true,
        conditional: true,
      });
      expect(result.validationErrors).toEqual([]);
      expect(
        result.report.scenarios
          .slice(0, 2)
          .map((scenario) => scenario.candidates[0]!.secondRun?.outcomeKind),
      ).toEqual(['event-created', 'event-created']);
      for (const scenarioIndex of [0, 1]) {
        const candidate = result.report.scenarios[scenarioIndex]!.candidates[0]!;
        expect(candidate.baselineAfterSecondVersion).toBe(2);
        expect(candidate.baselineContentChangedOnSecond).toBe(true);
        expect(candidate.eventCount).toBe(1);
        expect(candidate.typedEvidenceCount).toBeGreaterThan(0);
        expect(candidate.typedEvidenceKinds).toEqual(
          expect.arrayContaining([expect.stringMatching(/^(present|absent)->(present|absent)$/)]),
        );
        expect(candidate.auditReasonCodes).toContain('event-created');
        expect(candidate.notificationCount).toBe(0);
      }
      expect(result.report.scenarios[1]!.candidates[0]).toMatchObject({
        baselineAfterFirstValidatorsPresent: false,
        baselineAfterSecondValidatorsPresent: false,
        noFeedCandidateCount: 0,
      });
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
      rmSync(evidenceDir, { recursive: true, force: true });
    }
  });

  it('异常路径写 fatal 分类并逐项完成 Coordinator、数据库与精确目录清理', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-fatal-'));
    const evidenceDir = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-fatal-evidence-'));
    const clock = new FakeClock(Date.parse('2026-09-06T00:00:00.000Z'));
    try {
      const result = await runH3aCampaign({
        candidateSha: 'e'.repeat(40),
        buildHash: 'f'.repeat(64),
        rootDir,
        evidenceDir,
        mode: 'production-preview',
        clock,
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        request: makeOfflineProductTransport(),
        onPoll: () => {
          const error = new Error('bounded poll failure');
          Object.assign(error, { code: 'POLL_FATAL' });
          throw error;
        },
        maxCandidateMs: 15_000,
      });

      expect(result.report.fatalErrorCode).toBe('POLL_FATAL');
      expect(result.validationErrors).toContain('campaign fatal：POLL_FATAL');
      expect(result.report.cleanup).toMatchObject({
        coordinatorActive: 0,
        coordinatorPending: 0,
        schedulerStopped: true,
        hostGateEntries: 0,
        watchRepositoryClosed: true,
        sourceServiceClosed: true,
        rootRemoved: true,
        idempotentDispose: true,
        errorCodes: [],
      });
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
      rmSync(evidenceDir, { recursive: true, force: true });
    }
  });
});
