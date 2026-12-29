import type { OwnedSubscription, SubscriptionObserver } from '@getpaseo/client';
import type { SessionOutboundMessage } from '@getpaseo/protocol/messages';

export function ownedSnapshot<T>(initial: T, onRelease: () => void | Promise<void> = () => {}) {
  type Snapshot = T & { subscriptionId: string };
  let current: Snapshot = { ...initial, subscriptionId: 'host-assigned' };
  const observers = new Set<SubscriptionObserver<Snapshot>>();
  let released = false;
  let close!: () => void;
  const closed = new Promise<void>(resolve => { close = resolve; });
  const subscription: OwnedSubscription<T> & { closed: Promise<void> } = {
    get subscriptionId() { return released ? null : current.subscriptionId; },
    ready: Promise.resolve(current),
    closed,
    subscribe(observer) {
      if (released) throw new Error('Subscription released');
      observers.add(observer);
      observer.snapshot(current);
      return () => observers.delete(observer);
    },
    async release() {
      if (released) return closed;
      released = true;
      observers.clear();
      try { await onRelease(); } finally { close(); }
    },
  };
  return {
    page: { ...initial, subscription },
    snapshot(value: T) { current = { ...value, subscriptionId: 'restored' }; for (const observer of observers) observer.snapshot(current); },
    update(message: SessionOutboundMessage) { for (const observer of observers) observer.update(message); },
    error(error: unknown) {
      for (const observer of [...observers]) observer.error?.(error);
      void subscription.release().catch(() => {});
    },
  };
}
