# Creation Log

## Source

"From Spaghetti Code to Clean Code: What I Started Doing Differently" by Preeti yadav.
https://dev.to/preeti_yadav/from-spaghetti-code-to-clean-code-what-i-started-doing-differently-2lj4
Published April 11, 2025.

The article lists five habits: meaningful class and variable names, a consistent folder structure, breaking things into reusable components, comments that actually help, and writing with the team in mind.

## What This Skill Adds

The article is a short list of practices. The skill turns each one into a decision rule a reviewer can apply without re-reading the article.

| Article point | Skill section | What was added |
| --- | --- | --- |
| Meaningful names | Habit 1, `references/naming.md` | Rules per category, language case conventions, rename triggers, a generic-name list |
| Consistent folder structure | Habit 2, `references/file-layout.md` | Four layout templates, the test for adding a folder, folder naming rules |
| Reusable components | Habit 3, `references/reuse.md` | The extraction test, the cost of premature abstraction, when to copy on purpose |
| Comments that help | Habit 4, `references/comments.md` | Four comment forms that survive review, a delete list, comment budget |
| Team in mind | Habit 5, `references/review.md` | The ordered review pass, severity rubric, comments not worth writing |

Added beyond the article:

- `scripts/code-hygiene.sh` for the mechanical checks a linter cannot judge.
- A review checklist in `SKILL.md`.
- A separation of a cleanup from a behavior change, so the habits do not become a rewrite mandate.

## Files

```text
clean-code-habits/
├── SKILL.md
├── CREATION-LOG.md
├── references/
│   ├── naming.md
│   ├── file-layout.md
│   ├── reuse.md
│   ├── comments.md
│   └── review.md
└── scripts/
    └── code-hygiene.sh
```

## Locations

The tracked copy is the source of truth:

    /home/pauk/Projects/term/packages/term-skills/quality/clean-code-habits/

The runtime copy sits in the personal corpus, where the skill indexer finds it:

    /home/pauk/Projects/term-skills/clean-code-habits/

Keep the two byte-identical. After editing the tracked copy:

```bash
cp -a /home/pauk/Projects/term/packages/term-skills/quality/clean-code-habits/. \
      /home/pauk/Projects/term-skills/clean-code-habits/
```

## Review State

Validated with the package tooling on the tracked copy:

```bash
cd /home/pauk/Projects/term/packages/term-skills
python3 -B tools/audit_skills.py --base . --root quality --summary
```

An automated audit checks format and links. It does not certify the advice. A human still has to agree that the guidance is right.
