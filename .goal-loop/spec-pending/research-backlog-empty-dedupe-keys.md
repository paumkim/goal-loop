## Research backlog empty dedupe keys

Research findings and hand-filed backlog items use normalized ids and dedupe keys for upsert matching. Keys that normalize to an empty string, including punctuation-only legacy entries, are ignored rather than treated as a shared identity. Distinct findings therefore remain distinct when their dedupe keys normalize to empty; ordinary normalized id/key matches retain update and done-item protection.
