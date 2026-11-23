/** Shared physical request capacity; cancellation alone must not release a slot. */
export class RequestCapacity {
  private used = 0;
  constructor(private readonly maximum = 8) {
    if (!Number.isSafeInteger(maximum) || maximum < 1) throw new Error('翻译并发容量无效');
  }
  tryAcquire(): (() => void) | null {
    if (this.used >= this.maximum) return null;
    this.used++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.used--;
    };
  }
}
