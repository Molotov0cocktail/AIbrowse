/// <reference lib="dom" />
import { BYOK_BUTTON, isByokRoute } from './ui-byok';
/** The opening action is never exposed in the page facade. Native dispatch is its one-use claim. */
export function installByokInput(owner: Window & typeof globalThis, open: () => Promise<unknown>) {
  const trusted = Object.getOwnPropertyDescriptor(new owner.Event('click'), 'isTrusted')?.get;
  const target = Object.getOwnPropertyDescriptor(owner.Event.prototype, 'target')?.get;
  const phase = Object.getOwnPropertyDescriptor(owner.Event.prototype, 'eventPhase')?.get;
  const seen = new WeakSet<Event>();
  let disposed = false;
  const click = (event: Event) => {
    if (disposed || seen.has(event)) return;
    seen.add(event);
    try {
      if (
        trusted?.call(event) !== true ||
        phase?.call(event) !== 1 ||
        !isByokRoute(owner.location.href)
      )
        return;
      const button: unknown = target?.call(event);
      if (
        !(button instanceof owner.HTMLButtonElement) ||
        button.id !== BYOK_BUTTON ||
        button.type !== 'button' ||
        button.disabled ||
        !button.isConnected ||
        owner.document.getElementById(BYOK_BUTTON) !== button
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // Invoke synchronously while the trusted event is current, before any page handler.
      void open().catch(() => undefined);
    } catch {
      /* A malformed event cannot create authority. */
    }
  };
  owner.addEventListener('click', click, true);
  return () => {
    disposed = true;
    owner.removeEventListener('click', click, true);
  };
}
