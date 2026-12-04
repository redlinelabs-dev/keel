---
status: accepted
---

# The guard steers before it asks

On 2026-12-03 an overnight `/implement-spec` run sat idle for seven hours on one
confirm: `git push … && gh pr create --draft`, chained, so the push waited too and
no later ticket started. The activity log showed the owner was approving most
confirms without reading them, so the confirm protected little and cost a night.
November's overlay (blocks whose reason names a rewrite) had already removed
hundreds of confirms with no one at the keyboard. Instruction text alone failed:
the `/implement-spec` preflight told the agent to clear approvals first.

Decision: **a confirm is the last resort. Where a safe form of a command exists,
the guard redirects; where a chain hides a gated command, it asks for the command
alone; where only the owner can decide, an explicit unattended mode blocks
instead of waiting.**

- **Redirects are their own policy section** (`bash.redirect`), checked after
  `blocked`, with their own verdict in the activity log, so a redirect is never
  counted as a catastrophe block and an agent retrying one rewrite in a loop is
  visible. Converted rules keep the shipped pattern; only the verdict changes.
- **A redirect must keep what the confirm protected.** The rewrite answers the
  question the confirm put to the owner (curl on its own line answers "is a
  secret leaving?"). One conversion moves the check rather than keeping it:
  piping a fetched script into an interpreter redirects to download, read, then
  run the file, so the agent reads the code the owner was being asked to approve.
  Chosen knowingly: those approvals were being given unread.
- **Chains split.** A confirm rule matched in a command with `&&`, `||`, `;` or a
  newline outside stripped payloads blocks with "run it alone", so a confirm holds
  back only itself. Pipes don't split, because the pipe is often the danger. Rules
  that are chains by definition (source a secrets file, then send) opt out.
- **Pull requests are judged by whose repo they target, not by draft state.** A
  draft publishes the same content as a ready PR, and `gh pr ready` is unguarded.
  `gh pr create` is allowed when `--repo` and every GitHub remote belong to an
  owner listed in the overlay, read from git as in ADR-0005. Gists still confirm.
- **Unattended mode is explicit** (`KEEL_GUARD_UNATTENDED=1` at launch), never
  inferred from Claude Code's permission mode. Every confirm, path rules and the
  guard's own policy included, becomes a block telling the agent to skip the step
  and report it.

Considered: allowing draft PRs (protects nothing, above); reusing `bash.blocked`
for redirects (no code, but the log can't tell steering from a stop).

Off switches: a `bash.allow` entry exempts any redirect or chain split; unset
`KEEL_GUARD_UNATTENDED` to end unattended mode; `KEEL_GUARD_OFF=1` as before.
