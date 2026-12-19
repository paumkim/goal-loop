# Messaging cross-instance inbox race

`AgentMessaging` now shares its per-inbox promise chains through a `Symbol.for` registry on `globalThis`, so concurrent `send`, `drain`, and `drainDelivered` mutations are serialized across plugin instances and duplicate module copies. This prevents a last-writer-wins overwrite from dropping durable agent mail. `test/runtime/messaging.test.ts` proves two instances sending concurrently retain both messages.
