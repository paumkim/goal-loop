# Event pump replay dedupe

Pump-side session callbacks now share the event router's replay window. A repeated `session.execution.started` event no longer calls `noteActive` again and cannot restart the work-loop idle countdown; repeated model-selection and session-deletion events also notify wiring only once. Terminal report capture keeps its existing retry-on-storage-failure behavior.
