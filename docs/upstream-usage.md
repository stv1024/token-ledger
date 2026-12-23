# Proposal for structured usage delivery in Paseo

Draft for upstream review. This document describes an additive interface. Existing hosts do not implement it.

## Preserve original request and turn identities

Codex app-server v2 includes `threadId`, `turnId` and `tokenUsage.last` plus `tokenUsage.total` in `thread/tokenUsage/updated`. Its token breakdown exposes `cacheWriteInputTokens`. In Paseo 0.22.4 the Codex adapter projects the usage into three counts and context fields. The notification transform drops the native turn ID. Cancellation can finish the foreground turn before the provider's final usage arrives. An agent snapshot can then name a different foreground turn.

Please expose an optional structured request event to plugins. Include the native session and turn, the corresponding Paseo turn, a provider session generation, a stable request identity or sequence, the original counts and explicit input semantics. Carry the native identity through interruption and delivery after the next turn starts. If no association is known, mark the event unassigned. State whether terminal usage covers a single request, a turn or a session.

For a synthetic Codex request with 100 input, 40 cache reads, 20 cache writes and 10 output, the known total is 110. The disjoint components are 40 uncached, 40 read, 20 written and 10 output. An omitted write must remain unknown. A known zero must survive serialization.

## Preserve OMP step data before formatting

OMP reply steps carry uncached input, cache reads, writes, output and optional reported cost. The live adapter currently publishes cumulative session usage separately from display metrics. The formatted strings lose precision, and a missing cost label cannot distinguish zero from an absent value.

Please expose optional raw step counts and cost or a structurally equivalent turn aggregate on completion. Include the branch epoch, included auxiliary work, known coverage and a finality flag. Preserve session snapshots separately. An aborted or partially observed turn should explicitly indicate its coverage.

## Acceptance scenarios

1. Cancel turn A, open B, then deliver A's last request. Assign it to A exactly once. Replaying an update after reconnect must not charge B.
2. Emit two identical requests with different sequence numbers. Both must count. Replaying either sequence must have no effect.
3. Reuse a foreground ID after a session restart. A delayed update from the old generation must stay separate.
4. Deliver zero, omitted and positive cache writes through provider, protocol, SDK and plugin. Assert all three states independently.
5. Complete an OMP turn with two replies and a tool result. Preserve the two raw replies, including a zero cost, independently of the session totals and localized labels.
6. Switch branches or compact during a turn. Uncertain ownership must survive as uncertainty. A counter reset must not create a negative charge or a fresh full-session charge.

Compatibility requires optional fields and a capability check. Old clients can continue to use snapshots and formatted metrics. No client should have to parse display text to recover counts.
