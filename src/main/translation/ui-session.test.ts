import { it, expect, vi } from 'vitest';
const state = vi.hoisted(() => ({
  sessions: [] as {
    protocol: { handle: ReturnType<typeof vi.fn>; unhandle: ReturnType<typeof vi.fn> };
    setPermissionRequestHandler: ReturnType<typeof vi.fn>;
    setPermissionCheckHandler: ReturnType<typeof vi.fn>;
    webRequest: { onBeforeRequest: ReturnType<typeof vi.fn> };
    on: ReturnType<typeof vi.fn>;
  }[],
  nextId: 0,
}));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    protocol: {},
    session: {
      fromPartition: vi.fn(() => {
        const value = {
          protocol: { handle: vi.fn(), unhandle: vi.fn() },
          setPermissionRequestHandler: vi.fn(),
          setPermissionCheckHandler: vi.fn(),
          webRequest: { onBeforeRequest: vi.fn() },
          on: vi.fn(),
        };
        state.sessions.push(value);
        return value;
      }),
    },
    BrowserWindow: class extends EventEmitter {
      destroyed = false;
      webContents: InstanceType<typeof EventEmitter> & {
        id: number;
        mainFrame: object;
        session: unknown;
        setWindowOpenHandler: ReturnType<typeof vi.fn>;
      };
      constructor(options: { webPreferences: { session: unknown } }) {
        super();
        this.webContents = Object.assign(new EventEmitter(), {
          id: ++state.nextId,
          mainFrame: {},
          session: options.webPreferences.session,
          setWindowOpenHandler: vi.fn(),
        });
      }
      async loadURL() {}
      show() {}
      isDestroyed() {
        return this.destroyed;
      }
      destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        this.emit('closed');
      }
    },
  };
});
import { TranslationUiHost } from './ui-host';
import type { UserDocumentBinding } from './document-leases';
it('同host复用一个Session，关闭一窗不拆另一窗资源；dispose统一回收协议', async () => {
  const ipc = { handle: vi.fn(), removeHandler: vi.fn() };
  const host = new TranslationUiHost(
    ipc,
    new Map([['popup.html', Buffer.from('fixture')]]),
    'fixed-preload',
    {} as ConstructorParameters<typeof TranslationUiHost>[3],
  );
  const release1 = vi.fn(),
    release2 = vi.fn();
  const binding = (release: () => void) =>
    ({
      signal: new AbortController().signal,
      isCurrent: () => true,
      release,
    }) as UserDocumentBinding;
  const first = await host.open({
    kind: 'popup',
    binding: binding(release1),
    onCommand: vi.fn(),
    show: false,
  });
  const second = await host.open({
    kind: 'options',
    binding: binding(release2),
    onCommand: vi.fn(),
    show: false,
  });
  expect(state.sessions).toHaveLength(1);
  expect(first.webContents.session).toBe(second.webContents.session);
  const isolated = state.sessions[0];
  expect(isolated.protocol.handle).toHaveBeenCalledOnce();
  expect(isolated.webRequest.onBeforeRequest).toHaveBeenCalledOnce();
  first.destroy();
  expect(release1).toHaveBeenCalledOnce();
  expect(second.isDestroyed()).toBe(false);
  expect(isolated.protocol.unhandle).not.toHaveBeenCalled();
  const resource = isolated.protocol.handle.mock.calls[0][1] as (request: {
    url: string;
  }) => Response;
  expect(await resource({ url: 'aibrowse-translation-ui://client/popup.html' }).text()).toBe(
    'fixture',
  );
  host.dispose();
  host.dispose();
  expect(release2).toHaveBeenCalledOnce();
  expect(isolated.protocol.unhandle).toHaveBeenCalledExactlyOnceWith('aibrowse-translation-ui');
  expect(ipc.removeHandler).toHaveBeenCalledOnce();
});
