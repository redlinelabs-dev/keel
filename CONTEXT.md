# keel

A thin, durable layer under Claude Code. This glossary is the vocabulary for deciding
what keel carries and where knowledge lives; the decisions behind it are in `docs/adr/`.

## Language

### Knowledge

**Derivable fact**:
A fact whose source of truth is code — a `grep` can falsify it. Never stored; its
carrier is looking (registry → open the repo → read the live truth).
_Avoid_: cached fact, synced fact

**Decided fact**:
A fact whose source of truth is the user — a preference, convention, or decision,
recorded with its why. Only the user can falsify it, by deciding otherwise.
_Avoid_: wisdom, learnings

**Machine fact**:
A fact true only on one box — toolchain paths, WSL quirks, which shell builds what.
Lives in auto-memory and correctly stays behind.

**Observation**:
An append-only record of what happened — the activity log. Never stale, only old.
Distinct from a conclusion drawn from it, which is a decided fact and contestable.
Hindsight's "observations" (what `keel search --observations` returns) are
conclusions in this vocabulary; the flag keeps the API's name.

**Logic**:
Reusable behavior. Its carrier is software — a package or template — never memory.
Extracted only after real duplication, never speculatively.

**Registry**:
The one note listing projects: name, remote, one-line purpose. The sole deliberate
cache of a derivable fact, because there is no root to grep across machines.

**Convention**:
A decided fact that deletes per-machine variation instead of adapting to it
(e.g. "personal projects live at `~/personal/<name>`").
_Avoid_: configuration — that is the thing a convention replaces

### System

**Carrier**:
The single named mechanism responsible for moving a datum. Every datum has exactly
one — two carriers is ambiguity with no rule for which wins; zero is a gap someone
rediscovers later as a missing feature.
_Avoid_: transport, sync

**Network**:
A set of machines pointed at the same memory backend. A local adapter is a network
of one. Networks never meet, and keel has no concept that spans them.

**Adapter**:
A keel bridge plugin that wires an external memory engine into Claude Code through
documented surfaces (`.mcp.json`).
_Avoid_: integration, backend plugin

**Engine**:
The external system an adapter wires in (Basic Memory, Hindsight). Swappable, and
never load-bearing for remembering.

**Ambient recall**:
Claude Code loading the current project's memory index natively. No keel code;
the floor everything else stands on.

**Query recall**:
keel's `UserPromptSubmit` hook scoring fact files across projects against the
prompt and injecting the few that clear a relevance floor, fenced as data.
_Avoid_: search (that is bank search), retrieval

**Bank search**:
`keel search` — one request to a Hindsight bank, made when the user or the `reflect`
skill runs it. A server answers it, so no hook runs it (ADR-0003).
_Avoid_: recall — that is the hook above, though the Hindsight endpoint it calls is named recall

**Felt need**:
A need that has occurred at least once, here, to the user — not in someone else's
demo, repo, or documentation. The admission bar for anything beyond prose (ADR-0001).

### Guard

**Block**:
The guard refusing a command outright, with no safe form to offer.
_Avoid_: deny

**Confirm**:
The guard handing a command to the human to approve or refuse. The only verdict
that waits on someone being at the keyboard.
_Avoid_: ask, prompt (as a noun for the verdict)

**Redirect**:
The guard refusing a command while naming a safe rewrite, so the agent retries
without the human. Stricter than a confirm: the dangerous form is never offered.
_Avoid_: soft block, steer

**Unattended run**:
A session the owner launched to work without them, in which no confirm can be
answered: each becomes a block the agent skips and reports.
_Avoid_: AFK mode, headless
