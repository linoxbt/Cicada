// A typed event emitter. Listeners that throw are isolated: one bad UI handler must not stop
// the link engine that called it.

type Handler<T> = (value: T) => void;

export class Emitter<Events extends Record<string, unknown>> {
  private handlers = new Map<keyof Events, Set<Handler<never>>>();

  on<K extends keyof Events>(event: K, cb: Handler<Events[K]>): () => void {
    let set = this.handlers.get(event);
    if (!set) this.handlers.set(event, (set = new Set()));
    set.add(cb as Handler<never>);
    return () => set.delete(cb as Handler<never>);
  }

  emit<K extends keyof Events>(event: K, value: Events[K]): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const cb of [...set]) {
      try {
        (cb as Handler<Events[K]>)(value);
      } catch (err) {
        console.error(`[cicada] ${String(event)} listener failed`, err);
      }
    }
  }
}
