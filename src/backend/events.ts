// 类型化事件总线：backend → main → renderer。
import type { StudioEvent } from '../shared/types.js';

type Listener<T> = (evt: T) => void;

export class Bus {
  private readonly listeners = new Map<StudioEvent['type'], Set<Listener<StudioEvent>>>();

  on<K extends StudioEvent['type']>(type: K, fn: Listener<Extract<StudioEvent, { type: K }>>): () => void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(fn as Listener<StudioEvent>);
    this.listeners.set(type, set);
    return () => set.delete(fn as Listener<StudioEvent>);
  }

  emit(evt: StudioEvent) {
    for (const fn of this.listeners.get(evt.type) ?? []) {
      try {
        fn(evt);
      } catch {
        // 一个监听器出错不影响其它监听器
      }
    }
    for (const fn of this.listeners.get('*' as StudioEvent['type']) ?? []) fn(evt);
  }
}
