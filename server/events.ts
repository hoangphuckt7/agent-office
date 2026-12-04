import type { OfficeEvent } from './types.js';

type Listener = (event: OfficeEvent) => void;

class EventBus {
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(type: OfficeEvent['type'], payload: Record<string, unknown> = {}) {
    const event: OfficeEvent = { type, payload, ts: new Date().toISOString() };
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch {
        // Ignore broken client stream listeners
      }
    }
  }
}

export const bus = new EventBus();
