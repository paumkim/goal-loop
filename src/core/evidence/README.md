# src/core/evidence/

Dossier builders plus the verify / reach / sign / attestation records.

| File | What it is |
| --- | --- |
| `dossier-attest.ts` | The sealed dossier, on trial again — the file leaves the process, and this module answers the question the counterparty holding that file actually… |
| `dossier-export.ts` | The file half of the dossier: `goal.dossier.export` writes the same Markdown the `goal.dossier.copy` palette command puts on the clipboard into a… |
| `dossier-index.ts` | The inventory, one file — `goal.dossier.index` scans one directory (the host's cwd) for the dossier family's exported artifacts and writes ONE O_EXCL… |
| `dossier-outline.ts` | Pure view-model behind the status dialog's `dossier` outline rail: takes the Markdown document `buildLoopDossier` produces and cuts it into its… |
| `dossier-review.ts` | The whole interrogation, one file — `goal.dossier.review` re-runs the three sweeps (existence, ancestry, the seal) against the repository at the… |
| `dossier-seal.ts` | The sealed dossier — the record's own bytes plus a freshly probed attestation appendix, written as one file. |
| `dossier-view.ts` | Pure view-model behind the status dialog's `dossier` view: takes the Markdown document `buildLoopDossier` produces and classifies each LINE for… |
| `dossier.ts` | Pure builder behind the `goal.dossier.copy` palette command: renders the record the TUI snapshot carries as one self-contained Markdown document —… |
| `reach-record.ts` | The dossier's shas, on this line. |
| `record-attestation.ts` | Shared machinery for the three record attestations — verification (does the sha resolve), ancestry (is it on this line) and seal (does git verify a… |
| `sign-record.ts` | The dossier's shas, under seal. |
| `verify-matrix.ts` | Verification-check resolution and scope policy. |
| `verify-record.ts` | The dossier's shas, answered. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
