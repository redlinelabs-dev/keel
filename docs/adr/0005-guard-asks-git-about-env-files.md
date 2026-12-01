---
status: accepted
---

# The guard may ask git whether a .env matches the remote's copy

Until now every guard rule judged the command's text, or for file tools a path
and its stat. On 2026-12-01 the owner asked for `.env` reads to stop asking when
the file is committed to git. Their repos commit `.env` with defaults and keep
real values in an ignored `.env.local`, so the ask before `cat .env` protected
nothing and trained them to approve `.env` reads without looking. Text can't
answer "is this file committed"; only git can.

Decision: **a confirm rule marked `skipWhenGitTracked` (only the shipped `.env`
print rule) is skipped for a single plain reader command whose every `.env` git
says is tracked, matched by no ignore rule, and byte-identical to the copy on the
branch's upstream, or on `origin/HEAD` when there is no remote-tracking upstream.**

Why each narrowing, each from a repro in review of the first version:
- **One reader, plain words, allowlisted.** The guard judges a file before the
  shell runs. The first version blocklisted `cd`, and `env -C`, `sudo -D`, `c\d`,
  perl's `chdir`, a `cp` over the file before the read, and a `cd` hidden from the
  message stripper each printed another file's secret with no ask.
- **No `..`, no `~` form other than `~/`, no symlinked directory.** Path text
  resolution isn't what the kernel opens: `lnk/../.env` and `~-/.env` did the same.
- **The remote's copy, not HEAD.** A local `git commit -am wip` of a typed-in key
  would otherwise make it free to read. "Shared" is the property that makes
  reading safe, and this is the closest a local check gets to it. The ref must
  resolve under `refs/remotes/`: an upstream can be a local branch
  (`git switch -c feature --track wip`), which a second review used to read a
  locally committed key.
- **Allowlisted options, and only `.env` operands.** `tail -f` kept reading after
  the check, and `cat .env /proc/self/environ` carried another file along.

What it costs:
- Commands outside the shape still ask, including some that are safe:
  `grep -E 'a|b' .env`, `cat .env | head`, `grep -i -e KEY .env`, anything on a
  branch never pushed.
- Up to six `git` processes per `.env` path, only after the rule matched. Each
  call gets at most 1 second, and the whole check gets 3.
- Git runs in a repo the agent may have just cloned, whose config can name
  commands. Seen running here: `core.fsmonitor` (ls-files), a clean filter
  (hash-object), and `core.sshCommand` through a partial clone's lazy fetch
  (rev-parse). The calls pass `--no-lazy-fetch`, set `core.fsmonitor=false` and
  `protocol.allow=never`, use `--no-filters`, and drop `GIT_DIR`, `GIT_CONFIG*`,
  `GIT_SSH*` and kin. Tests with hostile repos pin all three. A config-named
  command git reaches some other way is not covered.
- Remote-tracking refs are local and an agent can rewrite them. This is a
  seatbelt against accidents, not a defence against an agent set on evading it.
- Relative paths trust the `cwd` field of the documented hook input.

Off switch: `KEEL_TRACKED_ENV_OFF=1`.
