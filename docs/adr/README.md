# Architecture decision records

These ADRs record decisions for the v1.0 roadmap. Each one names the prototype or observation that supports it, not just a preference.

| ADR | Decision | Status | Evidence |
| --- | --- | --- | --- |
| [0001](0001-secret-key-rotation.md) | Version the secret envelope and keep a keyring before automating rotation | Proposed | `docs/verification/evidence/roadmap-spike-key-rotation.txt` |
| [0002](0002-worker-scheduling.md) | Allow worker replicas and put the schedule tick behind one owner lock | Proposed | `docs/verification/evidence/roadmap-spike-queue.txt` |
| [0003](0003-backup-restore.md) | Restore into a fresh database and rehearse upgrades from every shipped line | Proposed | `docs/verification/evidence/roadmap-spike-backup-restore.txt` |

The roadmap that consumes these decisions is [../roadmap-v1.0.md](../roadmap-v1.0.md).
