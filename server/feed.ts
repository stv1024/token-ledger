type Listener = () => void;

const listeners = new Set<Listener>();

/**
 * Wakes every live plugin subscription. Tracker mutations call this after any
 * change a panel, pill, or overview can show. Wakes are coalesced per
 * subscription, so snapshots that arrive many times a second cost one push.
 */
export function notifyLedgerFeed(): void {
  for (const listener of [...listeners]) listener();
}

export function onLedgerFeed(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** One push per second is enough for live usage; the views are not interactive. */
const DEBOUNCE_MS = 1000;
/** Recomputes even without a wake, so a missed notification cannot freeze a view. */
const SAFETY_MS = 30_000;

export type FeedTiming = { debounceMs?: number; safetyMs?: number };

/**
 * Pushes the computed event whenever its content changes. The subscription
 * stays open until its signal aborts. `compute` must be a cheap in-memory read:
 * RPCs never wait for disk, so a feed must not either.
 */
export async function runFeed<Event>(
  context: { push(event: Event): Promise<void>; signal: AbortSignal },
  compute: () => Promise<Event>,
  timing: FeedTiming = {},
): Promise<void> {
  const debounceMs = timing.debounceMs ?? DEBOUNCE_MS;
  const safetyMs = timing.safetyMs ?? SAFETY_MS;
  let debounce: ReturnType<typeof setTimeout> | null = null;
  let safety: ReturnType<typeof setTimeout> | null = null;
  let wake: (() => void) | null = null;
  let changed = false;
  let last: string | null = null;
  const wakeNow = () => { const resolve = wake; wake = null; if (resolve) resolve(); };
  const waitForWake = () => new Promise<void>((resolve) => {
    if (context.signal.aborted) { resolve(); return; }
    wake = resolve;
    safety = setTimeout(() => { safety = null; wakeNow(); }, safetyMs);
  }).then(() => { if (safety) { clearTimeout(safety); safety = null; } });
  const off = onLedgerFeed(() => {
    changed = true;
    debounce ??= setTimeout(() => { debounce = null; wakeNow(); }, debounceMs);
  });
  context.signal.addEventListener('abort', wakeNow);
  try {
    while (!context.signal.aborted) {
      let event: Event;
      try {
        event = await compute();
      } catch (error) {
        if (context.signal.aborted) return;
        // A failed read must not end the subscription; the client cannot resubscribe on its own.
        console.error('token-ledger: subscription read failed; retrying', error);
        await waitForWake();
        continue;
      }
      if (context.signal.aborted) return;
      const fingerprint = JSON.stringify(event);
      if (fingerprint !== last) { last = fingerprint; await context.push(event); }
      if (context.signal.aborted) return;
      // A change that arrived during compute must not wait for another mutation.
      if (changed && debounce === null) debounce = setTimeout(() => { debounce = null; wakeNow(); }, debounceMs);
      changed = false;
      await waitForWake();
    }
  } finally {
    context.signal.removeEventListener('abort', wakeNow);
    off();
    if (debounce) clearTimeout(debounce);
    if (safety) clearTimeout(safety);
  }
}
