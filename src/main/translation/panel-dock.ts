import type { BrowserWindow, WebContentsView } from 'electron';
import { randomUUID } from 'node:crypto';
import {
  isPanelBoundsPayload,
  isPanelClosePayload,
  type PanelBoundsPayload,
  type TranslationPanelState,
} from '../../shared/types/translation-panel';

/** Owns exactly the view handed to open; the callback releases host authority, not native contents. */
export class TranslationPanelDock {
  private current: {
    token: string;
    view: WebContentsView;
    onClose: () => void;
    destroyed: () => void;
    bounds: PanelBoundsPayload['bounds'] | null;
  } | null = null;
  private sequence = 0;
  private disposed = false;
  constructor(
    private readonly options: {
      owner: BrowserWindow;
      onState: (state: TranslationPanelState) => void;
    },
  ) {
    const owner = options.owner;
    owner.on('resize', this.layout);
    owner.on('move', this.layout);
    owner.on('show', this.layout);
    owner.on('restore', this.layout);
    owner.on('hide', this.hide);
    owner.on('minimize', this.hide);
    owner.on('closed', this.dispose);
    owner.webContents.on('render-process-gone', this.failed);
    owner.webContents.on('did-start-navigation', this.navigation);
  }
  state(): TranslationPanelState {
    return Object.freeze({ sequence: this.sequence, token: this.current?.token ?? null });
  }
  open(view: WebContentsView, onClose: () => void): string {
    if (
      this.disposed ||
      this.options.owner.isDestroyed() ||
      view.webContents.isDestroyed() ||
      view === this.current?.view
    )
      throw Error('翻译侧栏宿主不可用');
    this.retire();
    if (this.disposed) throw Error('翻译侧栏宿主已关闭');
    const token = randomUUID(),
      destroyed = () => {
        if (this.current?.token === token) this.retire();
      };
    this.current = { token, view, onClose, destroyed, bounds: null };
    try {
      view.setVisible(false);
      view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
      view.webContents.on('destroyed', destroyed);
      this.options.owner.contentView.addChildView(view);
      this.changed();
      return token;
    } catch {
      this.retire();
      throw Error('翻译侧栏挂载失败');
    }
  }
  setBounds(input: unknown): boolean {
    if (!isPanelBoundsPayload(input) || input.token !== this.current?.token) return false;
    const owner = this.options.owner,
      bounds = input.bounds;
    if (owner.isDestroyed()) {
      this.hide();
      return false;
    }
    const [width, height] = owner.getContentSize();
    if (bounds.x + bounds.width > width || bounds.y + bounds.height > height) {
      this.current.bounds = null;
      this.hide();
      return false;
    }
    this.current.bounds = { ...bounds };
    // A hidden/minimized owner may not trigger another renderer resize when shown again.
    // Retain only validated geometry; layout rechecks it against the current content size.
    if (!owner.isVisible() || owner.isMinimized()) {
      this.hide();
      return false;
    }
    this.layout();
    return this.current?.token === input.token;
  }
  close(input?: { token: string }): boolean {
    if (!isPanelClosePayload(input) || input.token !== this.current?.token) return false;
    this.retire();
    return true;
  }
  private changed() {
    this.sequence++;
    try {
      this.options.onState(this.state());
    } catch {
      /* A consumer failure never retains native resources. */
    }
  }
  private hide = () => {
    try {
      this.current?.view.setVisible(false);
    } catch {
      this.retire();
    }
  };
  private layout = () => {
    const current = this.current;
    if (!current) return;
    const owner = this.options.owner;
    if (owner.isDestroyed() || current.view.webContents.isDestroyed()) {
      this.retire();
      return;
    }
    const b = current.bounds,
      [width, height] = owner.getContentSize();
    if (
      !b ||
      !owner.isVisible() ||
      owner.isMinimized() ||
      !b.width ||
      !b.height ||
      b.x + b.width > width ||
      b.y + b.height > height
    ) {
      this.hide();
      return;
    }
    try {
      current.view.setBounds(b);
      current.view.setVisible(true);
    } catch {
      this.retire();
    }
  };
  private failed = () => {
    this.retire();
  };
  private navigation = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (details.isMainFrame && !details.isSameDocument) this.retire();
  };
  private retire() {
    const current = this.current;
    if (!current) return;
    this.current = null;
    try {
      current.view.webContents.removeListener('destroyed', current.destroyed);
    } catch {
      /* Continue releasing all other resources. */
    }
    try {
      current.view.setVisible(false);
    } catch {
      /* Continue native cleanup. */
    }
    try {
      this.options.owner.contentView.removeChildView(current.view);
    } catch {
      /* Owner may already be closed. */
    }
    try {
      if (!current.view.webContents.isDestroyed())
        current.view.webContents.close({ waitForBeforeUnload: false });
    } catch {
      /* Still release the host observation. */
    }
    try {
      current.onClose();
    } catch {
      /* Still publish the retired token. */
    }
    this.changed();
  }
  dispose = () => {
    if (this.disposed) return;
    this.disposed = true;
    const owner = this.options.owner;
    owner.removeListener('resize', this.layout);
    owner.removeListener('move', this.layout);
    owner.removeListener('show', this.layout);
    owner.removeListener('restore', this.layout);
    owner.removeListener('hide', this.hide);
    owner.removeListener('minimize', this.hide);
    owner.removeListener('closed', this.dispose);
    owner.webContents.removeListener('render-process-gone', this.failed);
    owner.webContents.removeListener('did-start-navigation', this.navigation);
    this.retire();
  };
}
