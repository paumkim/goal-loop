# Workspace refresh entry write failures

Workspace refresh now isolates managed-file write failures like its other per-entry failures. A failed write leaves that file and its manifest hash unchanged, records a path-specific note, and allows later entries, the AGENTS.md maintenance pointer, and the manifest update to continue. Both unedited-template and legacy backup refresh paths are covered; a legacy backup is retained when the subsequent write fails. `test/core/workspace-refresh.test.ts` proves continuation and hash preservation for both paths.
