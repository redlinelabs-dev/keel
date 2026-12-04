# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

**keel's glossary is `CONTEXT.md` at the repo root.** Wherever `/domain-modeling` or another skill says `GLOSSARY.md`, read and write `CONTEXT.md` instead. Never create a `GLOSSARY.md` or `GLOSSARY-MAP.md` here: `CLAUDE.md`, the `guide` skill, `site/src/pages/technical.astro`, `docs/MEMORY-ARCHITECTURE.md` and `plugins/keel/test/env.test.mjs` all name `CONTEXT.md`.

## Before exploring, read these

- **`CONTEXT.md`** at the repo root.
- **`docs/adr/`**: read ADRs that touch the area you're about to work in.

## File structure

Single-context:

```
/
├── CONTEXT.md
├── docs/adr/
│   ├── 0001-admission-by-felt-need.md
│   └── ...
└── plugins/keel/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `CONTEXT.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR-0002 (one carrier per datum), but worth reopening because…_
