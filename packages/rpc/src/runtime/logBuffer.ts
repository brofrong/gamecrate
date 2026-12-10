// Общий для логов агента и логгера оркестратора. Без Effect, чтобы не тянуть рантайм
// в горячий путь логирования.
export class LogBuffer<T> {
  private items: Array<T> = [];
  private bytesTotal = 0;
  private droppedCount = 0;

  constructor(
    private readonly opts: {
      readonly maxItems: number;
      readonly maxBytes: number;
      readonly sizeOf: (item: T) => number;
      readonly dropped: (count: number) => T;
    },
  ) {}

  /** При переполнении выбрасывает самые старые. */
  push(item: T): void {
    this.items.push(item);
    this.bytesTotal += this.opts.sizeOf(item);
    this.enforceLimits();
  }

  /** Возврат пачки после неудачной отправки: она снова старейшая и уйдёт первой. */
  putBack(items: ReadonlyArray<T>): void {
    this.items.unshift(...items);
    for (const item of items) this.bytesTotal += this.opts.sizeOf(item);
    this.enforceLimits();
  }

  /** Если с прошлого вызова что-то выбросили, первым элементом идёт `dropped(n)`. */
  take(max: number): Array<T> {
    const n = Math.min(max, this.items.length);
    const taken = this.items.splice(0, n);
    for (const item of taken) this.bytesTotal -= this.opts.sizeOf(item);
    if (this.droppedCount > 0) {
      const marker = this.opts.dropped(this.droppedCount);
      this.droppedCount = 0;
      return [marker, ...taken];
    }
    return taken;
  }

  get length(): number {
    return this.items.length;
  }

  get bytes(): number {
    return this.bytesTotal;
  }

  private enforceLimits(): void {
    while (
      this.items.length > 0 &&
      (this.items.length > this.opts.maxItems ||
        this.bytesTotal > this.opts.maxBytes)
    ) {
      const removed = this.items.shift();
      if (removed === undefined) break;
      this.bytesTotal -= this.opts.sizeOf(removed);
      this.droppedCount++;
    }
  }
}
