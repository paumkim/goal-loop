# Coordinator FIFO submission order

Coordinator submit now reinserts the submitted lease after merging the snapshot and live records. This makes JSON lease order follow actual submission order when second-resolution timestamps tie, so queue, peers, merge-next, and wake selection choose the same FIFO head.

Regression coverage in `test/coordinator/coordinator-peers.test.ts` claims two leases, submits them in reverse claim order, ties their timestamps, and verifies queue order.
