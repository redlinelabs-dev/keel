# keel

**A keel is the beam a hull is built on — laid first, under everything, keeping the
vessel steady without ever being the boat — and that is exactly what this is to
[Claude Code](https://code.claude.com): a thin, durable layer underneath that holds
your sessions steady and your setup on course.**

Quick to stand up, just as quick to discard. It adds guards at the ingest boundary,
commit hygiene, an activity log, and wiring for a notes backend that stays yours —
plain files, synced however you choose. It rides on surfaces Anthropic documents,
and the few places it doesn't are
[listed with their exits](docs/DOCUMENTED-SURFACES.md#acknowledged-exceptions--undocumented-depended-on-said-out-loud).
The point is leverage, not bulk — a minimal customization of the stock tool that lets your own work compound into
a second brain across projects and machines, without keel ever becoming a second
product you maintain.

> **Status:** v0.12, personal tool built in the open. Issues and PRs welcome and may be
> politely declined. Fork freely; that's what the licence is for.

---

## Why this exists

Most agent harnesses grow until they're a second product you have to maintain. This one
stays small by obeying two rules.

### 1. Own your config, buy your capabilities

Sync, guardrails, and setup are **configuration** — personal, unshippable, correctly yours,
a few hundred lines. Memory, recall, and reflection are **capabilities** — general, valuable
to strangers, and already built better by people who do it full time. keel wires them in.
It does not reimplement them.

This rule was learned the hard way. Six separate times during design, the answer to "should
I build this?" turned out to be "someone already did": auto-memory, notes storage, profile
isolation, feature distribution, per-machine sync, and the status line all had mature
answers already shipping. What survived as genuinely worth owning is small and unglamorous.

### 2. Documented surfaces only

If Anthropic hasn't documented it, keel doesn't read, write, or parse it. No exceptions for
convenience. A feature that needs an undocumented surface is a feature that doesn't ship.
Where keel depends on one anyway, as a repair for breakage seen on a real machine,
[the exceptions table](docs/DOCUMENTED-SURFACES.md#acknowledged-exceptions--undocumented-depended-on-said-out-loud)
names it, its blast radius, and its exit.

This has teeth. The system keel replaced parsed session transcripts out of an undocumented
JSONL format to power search. It worked — and it was the least durable thing in the stack,
one format change from silent breakage. Claude Code's own changelog notes a release that
*"reduced transcript size up to 79×"*: exactly the kind of change that breaks a parser with
no test to catch it.

A test checks the file names keel's code touches against the allowlist; runtime access
stays on review, and `keel doctor` does not watch for it. See
[docs/DOCUMENTED-SURFACES.md](docs/DOCUMENTED-SURFACES.md) for the full table of what's
allowed and what's forbidden, each with a docs link.

---

## What's in the box

| Plugin | Default | What it does |
|---|---|---|
| **`keel`** | enabled | Security guard, ingest boundary, commit hygiene, activity log, query recall from your memory files, the `keel` CLI, and seven skills — `week` (what happened), `deck` (what's promised and what's next), `guide` (how all of it works), `setup` (configure this machine), `doctor` (diagnose and repair), `fleet` (put a repo on your CI and merge baseline), `reflect` (reason over a Hindsight bank in your session, citing what it drew on) |
| **`keel-memory`** | **disabled** | Wires [Basic Memory](https://github.com/basicmachines-co/basic-memory) as a local MCP server over plain markdown |
| **`keel-reflect`** | **disabled** | Wires a self-hosted [Hindsight](https://hindsight.vectorize.io) bank as an http MCP server — one memory across the machines you point at the same bank. URL and bank come from `keel setup`; see [NETWORKING.md](docs/NETWORKING.md). Ships one skill — `retain` (one document per file, addressed by `keel retain-id`) |

Adapters ship `defaultEnabled: false` — documented for *"plugins that add cost or scope a
user should opt into"* — so they install dormant. One command turns each on.

### The ingest boundary

Every `WebFetch`, `WebSearch`, and `mcp__*` result is wrapped in an envelope marking it as
untrusted **data**, not instructions. This raises the cost of the indirect prompt-injection
path — a poisoned web page or ticket body telling the agent to exfiltrate, install, or
approve something — as advisory context, not enforcement. `KEEL_INGEST_OFF=1` disables it. It also flags zero-width characters and bidirectional overrides — the standard
ways to hide instructions from human review.

Strictly read-only: it never blocks a call and never mutates a result. A guard that can
break your workflow is a guard you'll eventually disable.

### Security guard

Blocks irreversible catastrophe — recursive deletes of the filesystem root or a
system directory, `mkfs`, raw writes to block devices, fork bombs — and confirms with you before
exfiltration-shaped commands: piping a secret file to the network, copying an ssh key to
a remote host, force pushes, publishing local content to a gist. Where a shell command
has a safe form, it redirects instead (below).

An environment dump is redirected instead of confirmed: the guard refuses the command
with a reason that names the rewrite (name the variable you need, write `[e]nv` in a
search pattern, or `compgen -e` for names only), and the agent retries without you. Two
rules in the policy's `bash.redirect` section do this. The first needs `env` or
`printenv` where a command starts (the line's start, after `;`, `&`, `|`, `(`, a backtick
or `$(`, or opening an `ssh` command's quoted string; optionally behind `sudo`, `command`,
`exec`, `busybox`, `nohup` or `time` with bare flags, or from `/bin`, `/sbin` or their
`/usr` and `/usr/local` forms), right before `|`, `>` or the end. The second covers the
same words outside command position (behind `ssh`, `timeout` or `docker exec`, in a `{ }`
group, run from a path such as `/opt/env` or `./env`, or as a bare argument, where its
reason adds `./env` or `env/` for a directory), except a quoted pattern that opens with
`env|`, of a `grep`, `rg`, `ag` or `ack` that starts the command (`grep -E "env|hook"`),
and a path to a directory named `env` given as an argument (`ls apps/env`). A quoted `|`
reads as a command start, so `"hook|env|secret"` is redirected to `[e]nv`.
Both are pattern checks on the command text, so some shapes reach neither (`"env" | grep`,
`x=$(env)`, `scripts/env` without `./`, `stdbuf /opt/env`), and `bash.allow` exempts either.

`rm` with `-r`/`-f` (or `--recursive`/`--force`) on a path built from a variable is
redirected too: an empty variable turns `rm -rf "$DIR/x"` into `rm -rf /x`. The reason
names the rewrite: guard each variable as `"${VAR:?}"`, so an empty one stops the
command, or use a literal path. The rule needs `rm` where a command starts (the line's
start, after `;`, `&`, `|`, `(`, `{` or a backtick, or after `do`, `then`, `else`,
`xargs`, `sudo` or `exec`) and a `$NAME`, `${NAME}` or positional parameter (`$1`, `$@`,
`$*`, guarded as `"${1:?}"`; `"$@"` has no guarded form, so the reason names a loop,
`for f in "$@"; do rm -rf -- "${f:?}"; done`) later in the same command. It doesn't reach `$(...)` or
`${NAME:-default}`. `rm -rf $HOME` and its kin
still hit the catastrophe block, which runs first.

Four more shell-command rules redirect, each with the pattern it had as a confirm, except
that the compose rule now lets `--services` through as it did `--quiet`:

- `curl` or `wget` sending data (`-d`, `--data`, `--json`, `-F`, `-T`, `--post-data`) with
  a secret-sounding word (`.env`, a key path, `secret`, `token`, `password`, `.pem`) later
  on the same line is redirected to curl alone on its own line, with no such words on it,
  retried in a shell loop rather than with `--retry-delay`.
- Uploading a local file over HTTP (`-T`, `-d @file`, `-F name=@file`, `--post-file`) is
  redirected to sending the body inline, or, for text that mentions curl, to writing it
  with the Edit or Write tool rather than a heredoc.
- `docker compose config` is redirected to `config --quiet` or `config --services`.
- `git config --list` is redirected to `git config --get <key>`.

The first two reasons tell the agent to stop and ask you when the data really is a
credential or a file that has to leave the machine; a reason is text the agent reads, so
that part is instruction, not enforcement. A command that also matches a confirm rule has
no safe rewrite, so the confirm wins: `cat .env | curl -d @- …` and `curl -d "$(cat .env)" …`
are confirmed as a secret file sent to the network, not redirected.

`bash.redirect` is checked after the blocks (`bash.blocked` and protected deletions), and
only when no `bash.confirm` rule matches the command (a confirm skipped for a tracked `.env`
or a listed owner doesn't count). A redirect exits like a block, with `REDIRECTED`, the
reason and, like a block, the `bash.allow` entry that would exempt it and your overlay's
path on stderr, and the guard's log records the verdict `redirected`. Your overlay can add
redirects of its own, each a `pattern` and a `reason` that names the safe form.

If your overlay already redirected these by hand, as `bash.blocked` or `bash.redirect`
copies, `keel doctor` names each copy by its reason. An overlay block runs before every
redirect, so a copy coarser than the shipped pattern keeps catching what the shipped rule
lets through. A rule counts as a copy when its pattern catches every sample command
listed for one shipped redirect in `policy/redirect-examples.json`; that is a sample, not
a proof, so a broader rule (all of `curl`) is named too. The same file lists each shipped
redirect's rewrites and near misses that pass; doctor runs a named rule against those as
well and says which it catches, since removing it lets them through.
`keel doctor --clean-overlay yes` removes the named rules after copying the overlay to
`policy.json.keel-backup-<date>-<time>`, and prints the `cp` that undoes it. Without that flag, or a yes at a terminal, doctor
writes nothing. It reads only `bash.blocked` and `bash.redirect`; your other rules and keys
are kept.

When a `bash.confirm` rule matches a command that chains others with `&&`, `||`, `;` or a
newline, the guard redirects instead of confirming: the reason names the rule and tells the
agent to run the other commands first and the gated one alone, so only that one waits for
you. `git push && gh pr create` used to hold the push behind the PR's confirm. Separators
inside quotes, `$( )`, backticks, a comment, a heredoc body, a stripped commit message or
PR title and body, or a loop, `if` or `case` don't count, and neither do a pipe or a lone
`&`, because the pipe is often the danger itself. Separators inside a `( )` subshell or a
`{ }` group do count, unless they also sit inside a loop, `if` or `case`:
`(git push && gh pr create)` would stall the same way, and its parts can run alone.

A confirm rule with `"noChainSplit": true` always confirms instead. Eight shipped rules
have it, because their terms can sit in separate chained commands, so no piece of a split
would match: sourcing a secrets file and then sending an authenticated request (the chain
is the shape it catches), reading an MCP server's credentials, sending command-substituted
secrets, the three that render or archive key and credential material, and the two that
catch an interpreter naming key or credential paths. The split is logged as `redirected`,
and `bash.allow` exempts a chained command like any other.

Piping a script from `curl` or `wget` straight into `sh`, `bash`, `zsh`, `python` or
`perl` is redirected too: download it to a file, read it, then run the file. This one
moves the check rather than keeping it with you. You used to be asked, and those confirms
were mostly approved unread; now the agent reads the script, and nothing guards running
the downloaded file. Shapes that read the download as data pass (`python3 -c`,
`python3 -m`, `perl -e`, `bash -c`, or a script file named as an argument).

Printing a `.env` or `.env.<suffix>` file with a reader such as `cat`, `grep` or `less`
confirms; templates (`.env.example`, `.sample`, `.template`, `.dist`) pass. The confirm is skipped
for one shape: the whole command is a single `cat`, `head`, `tail`, `grep`, `nl`, `tac`,
`cut`, `column` or `strings` with plain, unquoted words (`2>/dev/null` allowed), options
from a short list per reader (no `tail -f`, `grep -r` or `grep -f`), and no file operand
other than `.env` files (not even a template). That read may be piped (single `|`, up to
four segments) into `grep` with one pattern, `head`, `tail`, `cut`, `sort`, `uniq`, `wc`, `nl`,
`column -t` or `tr`, each reading only its input, never a file. Git must say every one of those `.env` files is
tracked, not matched by an ignore rule, and identical to the copy on the branch's upstream
or `origin/HEAD`, whichever is a remote-tracking ref. That copy is what everyone with the
repo already has; the real values usually sit in an ignored `.env.local`, which still
confirms, as does a `.env` edited or committed locally but not pushed. The path must be a
regular file reached without `..` or a symlinked directory, resolved from the working
directory the hook event reports. Anything else keeps the confirm: a second command, a
redirect, quotes, a variable, a wrapper such as `env` or `sudo`, a git error, or more than
3 seconds of checking. The git calls run with the repo's fsmonitor, clean filters and lazy
fetch off; `KEEL_TRACKED_ENV_OFF=1` turns the skip off. The Read tool is not gated on
`.env` files at all.

`gh pr create` confirms unless the pull request goes to a repo whose owner you listed under
`github.owners` in your policy overlay (`{ "github": { "owners": ["you", "your-org"] } }`,
compared without regard to case). `keel setup` can fill the list: with `gh` installed and
signed in, it asks `gh` for your login and orgs, shows them, and adds the ones not yet
listed after you say yes. That is setup's network call; the guard itself only reads the
list. Draft or not makes no difference. The confirm is skipped only
when the whole command is one `gh pr create` with no separator, pipe, redirect, variable or
substitution outside its quoted title and body; every URL `git remote -v` prints is a
`github.com` URL with a listed owner; and any `-R`/`--repo`, `GH_REPO` or `gh-resolved`
default names a listed owner too. A remote on another host, an ssh host alias included,
or a `GH_HOST` other than `github.com`, keeps the confirm. Git is asked with the same hardening as the `.env` check, with no network
call and no reading of `gh`'s credentials. Remote config is local and an agent can rewrite
it, so this is a seatbelt against accidents, not a defence against an agent set on evading
it. An empty or missing list keeps the confirm. `gh gist create` always confirms, because a gist can
be public whoever owns it.

For a run you won't be there to answer, launch with `KEEL_GUARD_UNATTENDED=1 claude`.
Every point where the guard would confirm with you then blocks instead: shell-command confirms,
`paths.confirmRead` and `paths.confirmWrite`, and edits or shell writes to your policy
overlay. The block's reason tells the agent to skip that step, list it in its final report
with the command or path, and carry on with other work; that part is instruction text the
agent reads, while the block itself is enforced. The step doesn't run, so this is stricter
than a confirm, never looser. A chained confirm is split first, so only the gated command gets
skipped. Only the value `1` turns it on, and the guard never infers it from Claude Code's
permission mode. Set it for one launch rather than in `settings.json`'s `env` block, which
would make every session unattended. Each skipped step is logged with the verdict
`unattended` and the rule's reason, so in the morning
`grep '"verdict":"unattended"' ~/.claude/keel/activity/security-*.jsonl` lists them
(the directory is `$KEEL_ACTIVITY_DIR` if you set one), each with its time, tool, the
command or path, and the session's first 8 characters. Blocks, redirects and `bash.allow`
work as before, and `KEEL_GUARD_OFF=1` still turns the whole guard off.

An agent that edits a file through the shell (`sed -i`, a `python - <<EOF` script)
puts the new text in the command, so a test that mentions an attack shape gets a
confirm. The guard can't tell that apart from the real thing, so the fix is instruction
text. `keel doctor` checks your global CLAUDE.md for a paragraph that mentions the Edit
or Write tool together with `sed` or heredocs, and counts how many of the guard's
shell-command confirms in the last 7 days were shaped like `sed -i` or a heredoc script
(an `unattended` block counts as the confirm it replaced; heredoc bodies, such as commit messages, aren't read). It is a text match and a count by
command shape, advisory only; `KEEL_EDIT_CHECK_OFF=1` turns it off.

Those exfiltration rules are why this exists rather than deferring to
`permissions.deny`. The native deny list matches command *prefixes*, which handles
`Bash(rm -rf /:*)` perfectly and cannot express "curl with a credential file as its
payload". Run both — the deny list is a cheaper, earlier stop where it applies.

Private key and credential material (`~/.ssh/id_*`, `~/.aws/credentials`, and
kin) is **zero-access by default** — reads and writes blocked, public keys
exempt — and the block message itself documents the demotion: move the glob
into your policy's `paths.confirmRead` and reads become reasoned confirms
instead of walls. Rare workflows get free reign; never by accident.

It distinguishes **data from code in a heredoc**. Writing a Dockerfile that happens
to contain a recursive delete is file content and passes; the same text piped into
`bash` is code and is still blocked. That distinction is the reason this was ported
rather than copied — the original scanned the whole command string and blocked you
for writing documentation.

Policy ships inside the plugin, so it cannot drift from the code that reads it, and
it **fails closed**: an unreadable or invalid policy blocks every mutating tool —
Bash, Edit, Write — rather than silently allowing everything. Reads stay open, so a
broken policy cannot brick the session.

Because the shipped policy lives in the plugin cache — which updates replace
wholesale — editing it there isn't a real escape hatch. Yours lives at
`~/.config/keel/policy.json`, survives updates, and can both add rules and
**exempt** shipped ones via `bash.allow` — or `paths.allow` for path rules —
checked first and winning outright over the bash blocks, redirects and confirms (not
the confirm on a write to that file itself). A block tells you that file's path and the shape to write. An escape
hatch documented only in the source isn't one. `KEEL_GUARD_OFF=1` still disables
the guard entirely.

The guard is not a sandbox. Claude Code has its own OS-level
[Bash sandbox](https://code.claude.com/docs/en/sandboxing), off until you turn it on
with `/sandbox` or `sandbox.enabled`, and keel neither installs nor enables it. When
on, the OS limits what Bash, PowerShell, and Monitor commands and their child
processes can write and which hosts they can reach: Seatbelt on macOS, `bubblewrap`
and `socat` on Linux and WSL2. The built-in Read, Edit, and Write tools go through
permissions instead, and hooks and MCP servers run outside it. Its default read
policy still lets commands read `~/.ssh` and `~/.aws/credentials`. keel's guard is a
separate layer: a hook that checks each Bash, Read, Edit, and Write call before it
runs.

### Activity log

Records what you asked and what was concluded, tagged by repo and branch — so the
research, review, and dead-end work that never produces a commit is still
recoverable weeks later. `keel log` shows it; the `week` skill turns it into a
summary you can send.

Captured from documented hook payloads (`UserPromptSubmit` and `Stop`), never by
parsing transcripts. `KEEL_ACTIVITY_OFF=1` disables it; `KEEL_ACTIVITY_DIR`
relocates it.

### Query recall

Before each prompt, a hook scores the fact files under every project's memory
directory against what you typed and injects up to three, each citing its file,
inside a fence marked as data rather than instructions. Local reads only, no
network, and silence on most prompts by design: a memory that volunteers noise
gets tuned out. `keel recall "<prompt>"` shows what a prompt would receive;
`KEEL_RECALL_OFF=1` disables it.

### Session resume in herdr-core

herdr-core (`hc`, Herdr's terminal server) keeps terminals alive while their machine
is up. After a reboot — and every Windows restart, for a core running in WSL2 —
each kept terminal (herdr-app keeps the ones in its panes) comes back as a shell
and its program is not run again, so a pane that held Claude is now an empty
prompt. `claude -r` lists every session from that folder, which is guesswork when
several panes started in the same one.

Inside an hc terminal, a `SessionStart` hook labels the terminal with the
session's id and folder (`claude.session`, `claude.cwd`), taken from the
documented hook payload. It labels only when the Claude that ran it is the
terminal's foreground program, so a nested `claude -p` can't overwrite it, and
only for a folder whose path is letters (any alphabet, accents included), digits
and `. _ / space + @ , : = ~ ( ) -`.
`/exit` clears the label; a reboot doesn't give Claude the chance to. After a
reboot, `keel resume` lists the labelled panes whose own shell is the foreground
program, asks once, and types `claude --resume <id>` into each. It types into
sh-family shells and fish; for nu or PowerShell it prints the commands for you.
A pane with a program in front of its shell, or a stopped job under it, is left
alone, and so is a shell that started less than ten seconds ago, since it may
still be loading its startup files; run `keel resume` again for those. So is a
session whose label is on more than one pane (a Claude that crashed leaves its
label behind), and a pane on another machine connected to herdr-core: run
`keel resume` there. A second `keel resume` started while one is typing stops
instead of typing too (a `--dry-run` doesn't count). Before typing it
presses Ctrl+C to clear the pane's command line, so anything unsent there is
dropped (it stays visible above the new prompt), checks the pane again, and
gives up on a pane where hc holds the send because someone is typing. A program
started in that pane in the moment between the last check and the typing would
still get the text; hc has no way to send only if the shell is still in front.
`keel doctor` warns about Claude panes with no label, when a herdr-core is
already running. `KEEL_HERDR_OFF=1` disables the hook. Outside herdr-core it
does nothing.

### Commit hygiene

Blocks unwanted attribution trailers in commit messages. Whether you want those in your git
history is a preference — but it's a preference a model will forget, because it's one line
competing with a hundred others. A hook doesn't forget.

Configure with `KEEL_BLOCKED_TRAILERS` (comma-separated); `KEEL_TRAILERS_OFF=1` disables
the guard entirely. Fails **open** on any internal error, and only inspects actual
`git commit` invocations, so `git log --grep` still works.

---

## Install

Two lines inside Claude Code — vanilla or years-old setup, same two lines:

```
/plugin marketplace add redlinelabs-dev/keel
/plugin install keel@keel
```

That is the whole install. Hooks, CLI, and skills arrive together as a normal
plugin, and nothing about your existing configuration is touched — a plugin
install is additive by construction, which is what makes it safe on a machine
with history.

Then, in a fresh session, let Claude walk the configuration:

```
/keel:setup
```

It inspects what's already wired, asks only about the gaps — device name,
memory backend, recommended settings — and drives the CLI's flag form itself.
Re-runnable any time as a check-up, non-destructive on an existing install,
and the same conversation on a greenfield machine. Prefer doing it by hand?
`keel setup --memory-home ~/notes && claude plugin install keel-memory@keel`,
plus [`uv`](https://github.com/astral-sh/uv) for the engine and a fresh session
to pick it up.

### The fresh-start ceremony (optional)

If what you want is a *reset* — shed an accumulated config and start clean with
keel on top — that is a bigger decision than an install, and it stays a
deliberate, human-run script:

```sh
git clone https://github.com/redlinelabs-dev/keel && bash keel/scripts/install.sh
```

It walks the whole thing — dependency check, backup, optional reset to vanilla,
install, carry-over of whatever you want back from the old setup. Two promises
it keeps. It **never runs `sudo`**: where a system package is missing it prints
the exact command and waits for you to run it yourself. And it **never
deletes**: the reset step is a `mv`, and it prints the one-line undo before
doing anything. Every step is skippable, and the script is safe to re-run.

If you do reset, nothing is stranded. The old config is kept, and `keel migrate`
reads it to put back marketplaces and plugins — all of them, none of them, or one
at a time. It defaults to none, and stays available long after the install, so
declining costs nothing.

```sh
bash scripts/install.sh --dry-run    # print the plan, change nothing
bash scripts/install.sh --no-reset   # install alongside an existing setup
bash scripts/install.sh --no-backup  # skip the backup step (e.g. using this as an updater)
```

For the manual reset with every step explained, see
[docs/FRESH-START.md](docs/FRESH-START.md).

### The CLI

keel adds **no launcher, no wrapper, and no alias.** You invoke `claude`, exactly as
you would without it. Everything keel contributes — guards, the activity log,
skills — loads into a plain session.

The `keel` command is a small, read-mostly configuration tool. It lives on the
**Bash tool's** PATH rather than your shell's, so in practice Claude runs it for
you:

```
> what did I do last week?     → invokes the week skill
> check keel status            → Claude runs it and reports
```

```
keel status    what's active, what's optional, what each option costs   (read-only)
keel log       your activity records; --json feeds the week skill       (read-only)
keel search    what a Hindsight bank holds on a query, with sources;
               feeds the reflect skill. Logs each search's latency
               locally; --stats reads the log back
keel doctor    verify prerequisites; exit 1 on problems
               (read-only, except --clean-overlay yes, which removes
                policy-overlay rules a shipped redirect covers, after a
                dated backup, and prints the undo)
keel retain-id the id a memory file should be retained under, so the     (read-only)
               address is computed instead of remembered; --audit
               compares the Hindsight bank against the files on disk
keel settings  recommended posture, each rule explained and linked
               (--list reads without applying; nothing is written
                without a yes, and it only ever appends)
keel setup     names this machine and wires the adapters, writing to
               settings.json, the one user-level file Claude Code reads
               (--device <name> sets the activity-log device non-interactively)
               with gh signed in, it also shows your GitHub login and orgs
               and adds them to github.owners in your policy overlay on a
               yes (--github-owners yes; a dated backup first, and prints
               the undo)
keel update    pull the latest keel + any installed bridge plugins
               (the update slice of install.sh; the script stays the
                full-ceremony path for backup, reset, and first install)
keel migrate   restore marketplaces + plugins from a config a reset moved
               aside — lists what this machine is missing, then --all,
               --none, or --pick one at a time (default: none)
               also repairs the one state no vanilla install can be in: the
               official marketplace absent while Claude Code's own flag
               says it is present, which suppresses the reinstall forever
               (--from DIR, --dry-run; re-runnable for as long as the old
                config is on disk, which is indefinitely — and the repair
                works even when it is long gone)
keel link      put keel on your PATH (--dir, default ~/.local/bin)
keel resume    after a reboot, type `claude --resume <id>` into each
               herdr-core pane the session hook labelled whose shell is
               the foreground program (asks first; --yes, --dry-run)
```

If you'd rather type it yourself, `keel link` puts it in `~/.local/bin` — the
installer offers the same thing at step 6. You don't need it; Claude's Bash tool
finds the plugin binary on its own.

What it writes there is a shim, not a symlink, and that distinction is load-bearing.
A symlink has to name a version (`…/cache/keel/keel/<version>/bin/keel`), and an
update leaves the old version directory in place — so the link goes on resolving
perfectly well, to code that is weeks old, with no symptom. The shim reads
`installPath` from `installed_plugins.json` on every run instead, so there is no
versioned path left to go stale. `keel doctor` reports it if one ever does; `keel
update` migrates an old symlink the first time it sees one, and never touches a
file keel didn't write.

`keel` owns no runtime. It configures other people's tools and gets out of the way — which
means every file write is idempotent and surgical. It touches the `KEEL_*` keys it owns in
`settings.json` — plus, with your explicit consent, the `permissions` rules `keel settings
--yes` appends — backs the file up before the first write, and preserves everything else.
The one write that isn't to a file is `keel resume`, which types into herdr-core panes
after asking; its undo is the pane.
Config files belong to the user; a setup tool that clobbers them is a bug with a nice
interface.

`setup` is **flags-first** and only prompts on a TTY, so it works in scripts and CI. A tool
whose job is automation but which can only be driven by a human isn't automation.

---

## Requirements

- **Node.js** — the hooks are plain `.mjs` with zero dependencies. Your machines may not
  have bun, deno, python, or jq; node is the portable floor.
- **For `keel-memory`:** [`uv`](https://github.com/astral-sh/uv) and **Python ≥ 3.12**.
  Note the floor — on Ubuntu 22.04 (Python 3.10, with no 3.12 in its repos) the adapter
  cannot run natively. `uv` provisions a suitable interpreter, which is *why* upstream
  recommends `uvx` rather than a bare pip install.

---

## Networks

See [docs/NETWORKING.md](docs/NETWORKING.md) for the practical setup. In short:
**features need no sync** — every machine installs the same plugin from the same
marketplace — and **memory is whatever adapter that machine points at.** keel
does not sync memory, because the adapter already decides whether it's shared.

A **network** is a set of machines pointed at the same memory backend. A local
adapter is a network of one; a self-hosted shared instance is a network of
several. Your work machines are a different network — a different backend, or
none. They are not connected and keel has no concept that spans them.

```
        ┌──────── keel (this repo) ────────┐
        │    features flow downward only    │
        ▼                                   ▼
┌────────────────────┐        ┌────────────────────┐
│ personal           │ ←never │ work               │
│ shared instance    │ meets→ │ local adapter only │
└────────────────────┘        └────────────────────┘
```

keel used to ship a git-repo sync for memory and instructions. It was removed:
once an adapter provides the sharing, a second sharing mechanism is two stores
with no rule for which one wins. Two `settings.json` lines still differ per
machine — the device name and the notes path — and that is the whole of it.

There is deliberately **no bridge, no export, and no sanitiser.** An earlier design kept
features and data in one repo, which forced an elaborate gated export — with a scanner that
refused to proceed if personal names appeared in the outbound diff — just to get
architecture onto a work machine safely. Separating features from data *deletes* that
problem rather than guarding it. About 600 lines of gating logic stopped existing.

---

## Development

```sh
node --test plugins/keel/test/*.test.mjs        # the whole suite
claude plugin validate .                        # marketplace
claude plugin validate ./plugins/keel           # each plugin
claude --plugin-dir ./plugins/keel              # load without installing
```

Guard tests assert two properties: that each guard fires on what it should, and that it
**fails open** on anything unexpected rather than breaking the session.

One quirk worth knowing: trailer fixtures are assembled from fragments at runtime. Writing
the literal string into a file a shell might echo will trip a correctly-configured commit
guard on your own machine — a nice proof the idea works, and a very annoying way to run a
test suite.

---

## Deliberately not included

- Parsing transcripts, `history.jsonl`, or any undocumented file
- A memory system, vector store, or LLM call of its own
- A daemon, web UI, or background service
- Credential management
- A status line — use [ccstatusline](https://github.com/sirmalloc/ccstatusline), which has a
  live-preview TUI and already covers usage limits, reset timers, and worktree state.
  keel neither ships nor depends on it, and some of its widgets read the session
  transcripts that keel's own code stays off

---

## Licence

MIT — see [LICENSE](LICENSE).

Hook patterns descend from [PAI](https://github.com/danielmiessler/PAI) by Daniel Miessler
(MIT), since renamed LifeOS. Credit where due; this is an independent implementation, not a
fork. [NOTICE](NOTICE) scopes exactly what was derived and carries the upstream licence.
