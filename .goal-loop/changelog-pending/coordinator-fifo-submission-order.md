# coordinator-fifo-submission-order

Coordinator submissions now preserve actual submission order for leases with identical timestamps. This keeps queue, peers, merge-next, and recovery wake selection aligned with the FIFO head when claims and submissions happen within one second. Added a reverse-submit regression test.
