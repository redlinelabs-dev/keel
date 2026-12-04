# Guard history: how good rules became a nuisance

The security guard was built to stop real harm, and most of its rules began with a
good reason. By December 2026 it was interrupting its owner often enough that they
approved prompts unread, and an overnight run sat idle for seven hours on one of
them (#31). This page records how that happened and what changed, so the next rule
is judged against it. Every claim cites a commit, PR, issue or ADR in this repo.

The decisions themselves live in the ADRs. This is the story connecting them.

## The felt pain

- **Prompts nobody reads.** A confirm that fires for safe commands teaches a quick
  yes. The guard's own commits said this three times: `13a09a1` ("a prompt that
  doesn't argue trains the yes it exists to prevent"), #21 ("trains the user to
  approve it without reading"), and #30 ("an ask that protects nothing trains
  approving .env reads without looking").
- **Stalled unattended work.** On 2026-12-03 an overnight `/implement-spec` run
  waited seven hours on a confirm for `git push … && gh pr create --draft`. The push
  was chained to the PR, so it waited too, and no later ticket started (#31).
- **Volume.** From October to early December the noisiest confirms were piping a
  fetched script into a shell (243), publishing to GitHub (68 in #31's count),
  environment dumps (67), uploads (38), credential sends (35) and compose config
  (34), all counted in #31.

## How the rules failed

**Rules that predate the admission bar.** The confirm tier came into keel with the
guard's port on 2026-07-25 (`e876546`). ADR-0001's felt-need bar came five days
later. The GitHub publish rule's pattern hasn't changed since the port, and the
port reckoned the cost of a false positive as "an inconvenience".

**Audits that only graded misses.** The July audits scored how faithfully the site's
guarantees held (`269309a`: 4/10, rising to 8/10 in `7fe75fd`). Each finding closed a
bypass, usually by adding a confirm. Nothing measured interruptions until #26 on
2026-11-20, whose evidence reads: "no test measures noise; a rule change that adds
interruptions passes CI."

**A regex can't read intent.** The environment-dump rule matched the *word* env:
"77 of the 104 came from one rule … nearly all of those were the word env inside a
grep pattern or a path" (`bef5467`). Commit messages that quoted `rm` were blocked
(`299fbcb`). Test strings written through heredocs read as commands. The workaround
each time was instruction text for agents, which held until a long unattended run
stopped following it (ADR-0006).

**Noise and protection were tangled.** Fixing the env-dump noise exposed that
`.env` reads had only been caught by that same accident (`bef5467`), so a new
`.env` rule was needed. It became the next nuisance, and ADR-0005 narrowed it by
asking git. Narrowing the fetch-into-interpreter rule (#21) briefly let two real
token sends through, closed in #25.

**Fixed one rule at a time.** Each round narrowed or reworded one rule. The question
"should this be a confirm at all?" waited until ADR-0006.

## What worked

- **Block with a named rewrite.** The owner's policy overlay of 2026-11-14 blocked
  four shapes and named the safe form in each reason. The agent rewrote and retried
  with no human involved. Confirms fell from 379 in October to 196 in November (#31).
  ADR-0006 makes this the guard's default where a rewrite exists.
- **Measuring against a real log.** The replay fixture (#26) put a ceiling on
  noise. The next PR took it from 104 noise confirms to 32 (`bef5467`), and caught
  that counting only confirms rewarded turning them into useless blocks.
- **Asking the source of truth.** ADR-0005 asks git whether a `.env` is shared
  instead of guessing from the command text.

## What changed

ADR-0006, spec #32, tickets #33–#41:

- redirects get their own policy section and log verdict;
- a confirm inside a chain asks to be run alone;
- PRs are judged by whose repo they target, not by draft state;
- an explicit unattended mode turns remaining confirms into skip-and-report blocks;
- doctor flags overlay rules that the shipped redirects make redundant.

## Before adding the next rule

- What does a false positive cost, and what will measure it?
- What happens when no one is at the keyboard to answer?
- Is there a safe form to redirect to, instead of a confirm?
- What else does the current rule catch, before narrowing it?
- Has this lesson appeared before? If so, the fix may belong one level up.
