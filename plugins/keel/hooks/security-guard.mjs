#!/usr/bin/env node
/**
 * security-guard.mjs — block catastrophe, confirm exfiltration, log elevation.
 *
 * TRIGGER: PreToolUse on Bash, Edit, Write, Read.
 *
 * WHAT THIS COVERS THAT `permissions.deny` CANNOT
 * The native deny list matches command *prefixes*, which is perfect for
 * `Bash(rm -rf /:*)` and useless for the rules that matter most here: "curl with
 * a credential file as its payload", "cat a secret and pipe it to the network",
 * "scp an ssh key to a remote host". Those are shapes, not prefixes, and they are
 * the whole reason this hook exists. Keep both — the deny list is a cheaper,
 * earlier stop for the cases it can express.
 *
 * THE HEREDOC DISTINCTION (the fix this port exists for)
 * Scanning the raw command string means any command that *writes a file
 * containing* dangerous-looking text gets blocked. Writing a Dockerfile with
 * `rm -rf /var/lib/apt/lists/*` in it is not a destructive command, but a naive
 * matcher cannot tell. Stripping heredocs wholesale is not the answer either,
 * because `bash <<EOF ... EOF` genuinely executes.
 *
 * The rule:
 *   heredoc redirected to a FILE      → data, not scanned  (cat > x <<EOF)
 *   heredoc piped into an INTERPRETER → code, still scanned (bash <<EOF, sh <<'EOF')
 *
 * FAIL MODE: closed. If the policy cannot be read or a pattern will not compile,
 * Bash is blocked with an actionable message rather than silently allowed. A
 * security control that fails open is decoration. The policy ships inside this
 * plugin so "missing file" should be impossible in normal operation, and
 * KEEL_GUARD_OFF=1 is the deliberate escape hatch.
 *
 * Derived from PAI's SecurityValidator (Daniel Miessler's PAI, MIT).
 */

import { readFileSync, appendFileSync, mkdirSync, existsSync, realpathSync, statSync, lstatSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, hostname } from "node:os";
import { join, dirname, basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A hardlink shares an inode with its target and has NO link to resolve, so
 * canonicalPath (realpathSync) can't see it — a fifth audit hardlinked a key
 * to a decoy and read it prompt-free. Catch it by identity: if the target is
 * a multiply-linked file, compare its dev:ino against the crown-jewel key
 * material. Gated on nlink >= 2, so the overwhelming common case (a normal
 * single-linked file) pays one stat and returns. The `ln` that MADE the
 * hardlink is now prompted at the Bash tier too — this is the file-tool
 * backstop for a link that already exists.
 */
function sharesInodeWithKeyMaterial(fp) {
  let st;
  try {
    st = statSync(fp);
  } catch {
    return false;
  }
  if (!st.isFile() || st.nlink < 2) return false;
  const id = `${st.dev}:${st.ino}`;
  const H = homedir();
  const isSecret = (dir, name) => {
    if (/\.pub$/.test(name)) return false;
    if (dir.endsWith("/.gnupg/private-keys-v1.d")) return true;
    if (dir.endsWith("/.ssh")) return /^id_|\.pem$|\.key$/.test(name);
    if (dir === H) return name === ".credentials.json";
    if (dir.endsWith("/.aws")) return name === "credentials";
    return false;
  };
  const scan = (dir, depth) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory() && depth > 0) {
        if (scan(full, depth - 1)) return true;
      } else if (e.isFile() && isSecret(dir, e.name)) {
        try {
          const s2 = statSync(full);
          if (`${s2.dev}:${s2.ino}` === id) return true;
        } catch {
          /* unreadable — skip */
        }
      }
    }
    return false;
  };
  return (
    scan(join(H, ".ssh"), 3) ||
    scan(join(H, ".gnupg", "private-keys-v1.d"), 0) ||
    scan(join(H, ".aws"), 0) ||
    scan(H, 0)
  );
}

/**
 * Resolve symlinks before a path is judged. A fourth audit demonstrated the
 * lexical hole: `path.resolve` does not follow links, so a symlink named
 * anywhere pointing at ~/.ssh/id_rsa or the policy file let a Write sail past
 * the "airtight" file-tool tier. Follow the link (or, for a not-yet-existing
 * target, the link on its parent directory) so the rule sees the real file.
 * Falls back to the lexical path when nothing resolves — the conservative
 * direction, never fewer matches.
 */
function canonicalPath(fp) {
  const abs = resolve(expandHome(fp));
  try {
    return realpathSync(abs);
  } catch {
    try {
      return join(realpathSync(dirname(abs)), basename(abs));
    } catch {
      return abs;
    }
  }
}

const HERE = dirname(fileURLToPath(import.meta.url));

function allow() {
  process.stdout.write(JSON.stringify({ continue: true }));
  process.exit(0);
}

/** Hard stop. Exit 2 is the documented block signal; stderr reaches the model. */
function block(reason, detail) {
  process.stderr.write(`[keel] BLOCKED: ${reason}\n${detail ? `\n${detail}\n` : ""}`);
  process.exit(2);
}

/**
 * Refuse, naming the safe rewrite (ADR-0006). The same exit-2 signal as a
 * block, labelled differently so the agent reads it as "retry like this", not
 * "stop". The reason carries the rewrite. Like block(), it names the off
 * switch, a bash.allow entry in the overlay, addressed to the owner: an agent
 * editing that file meets the policy's own confirm.
 */
function redirect(reason, detail) {
  process.stderr.write(
    `[keel] REDIRECTED: ${reason}\n${detail ? `\n${detail}\n` : ""}` +
      `\nIf this is wrong for the owner's machine, they can exempt it in ${USER_POLICY}:\n` +
      `  { "bash": { "allow": [ { "pattern": "<regex>", "reason": "why" } ] } }\n`,
  );
  process.exit(2);
}

/**
 * Hand the decision to the human — the documented PreToolUse shape.
 *
 * An earlier version emitted a top-level `{"decision": "ask"}`, a shape that
 * merely worked on the builds of the day. A cold review caught what that
 * means for this tier: if the platform stops honoring an undocumented shape,
 * every confirm rule becomes a no-op with no symptom — silent fail-open in
 * the one component whose job is to be loud. `hookSpecificOutput.
 * permissionDecision` is the documented contract, so it is the only shape
 * emitted.
 */
function ask(message) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: message,
      },
    }),
  );
  process.exit(0);
}

/**
 * Every point that would ask comes through here. In an unattended run
 * (ADR-0006) nobody can answer: on 2026-12-03 one confirm held an overnight
 * run for seven hours. So when the owner launched the session with
 * KEEL_GUARD_UNATTENDED=1 (only "1", and never inferred from Claude Code's
 * permission mode), the ask becomes a block that tells the agent to skip the
 * step and report it, logged `unattended` with the rule's reason. The step
 * is not run: unattended is stricter than a confirm, never looser.
 */
function confirm(reason, message, subject) {
  if (process.env.KEEL_GUARD_UNATTENDED === "1") {
    record("unattended", reason, subject);
    process.stderr.write(
      `[keel] UNATTENDED: ${reason}\n\n` +
        `This step needs the owner's approval, and this is an unattended run (KEEL_GUARD_UNATTENDED=1), so nobody can give it.\n` +
        `Skip this step. Don't retry it in another form. Add it to the list of skipped steps in your final report, with the command or path and this reason, then carry on with the rest of the work.\n` +
        `Subject: ${String(subject ?? "").slice(0, 300)}\n`,
    );
    process.exit(2);
  }
  record("confirm", reason, subject);
  ask(message);
}

if (process.env.KEEL_GUARD_OFF === "1") allow();

let input;
try {
  input = JSON.parse(readFileSync(0, "utf-8"));
} catch {
  allow(); // no parseable event — nothing to judge
}

const tool = String(input?.tool_name ?? "");
const ti = input?.tool_input ?? {};

// ── policy ──────────────────────────────────────────────────────────────────
let policy;
try {
  policy = JSON.parse(readFileSync(join(HERE, "..", "policy", "security.json"), "utf-8"));
} catch (e) {
  if (tool !== "Read") {
    block(
      "security policy could not be loaded — failing closed",
      `Expected: ${resolve(HERE, "..", "policy", "security.json")}\n` +
        `Error: ${String(e?.message ?? e)}\n` +
        `Reinstall the plugin, or set KEEL_GUARD_OFF=1 to proceed deliberately without a guard.`,
    );
  }
  allow();
}

// A file that parses is not the same as a policy that means anything. A policy
// missing its `bash` section permits every command the guard exists to stop, and
// a null one throws inside checkPath. Damaged shape gets the same treatment as a
// damaged file: fail closed for everything that can mutate — Bash, Edit, Write.
// Read stays open on purpose: a broken policy also silently drops the ~/.ssh
// write protection, which is why Edit/Write joined Bash here, but blocking
// reads would brick the session outright and teach the user to disable the
// guard rather than fix the file.
if (!policy || typeof policy !== "object" || !policy.bash || typeof policy.bash !== "object") {
  if (tool !== "Read") {
    block(
      "security policy is malformed — failing closed",
      `Expected an object with a "bash" section.\n` +
        `Path: ${resolve(HERE, "..", "policy", "security.json")}\n` +
        `Reinstall the plugin, or set KEEL_GUARD_OFF=1 to proceed deliberately without a guard.`,
    );
  }
  allow();
}

/**
 * Your policy, layered over the shipped one.
 *
 * The shipped policy lives inside the plugin cache, which `keel update` replaces
 * wholesale — so editing it there is not a real escape hatch, it's a change that
 * disappears the next time keel updates itself. This file lives outside the
 * cache and survives.
 *
 * What it can hold:
 *   bash.allow    patterns that EXEMPT a command from every shipped block rule.
 *                 Checked first and wins outright. This is the control you keep
 *                 when a shipped rule is wrong for your machine.
 *   bash.blocked  additional rules, appended to the shipped ones.
 *   bash.redirect likewise.
 *   bash.confirm  likewise.
 *   github.owners GitHub owners whose repos `gh pr create` may target without
 *                 a confirm (see prToListedOwners). Read from the overlay only;
 *                 the shipped policy carries none.
 *
 * A malformed overlay fails CLOSED for Bash rather than being ignored. Silently
 * dropping it is the worse failure: you'd believe a rule you wrote is in force
 * when it isn't, which is exactly the false confidence a guard must never sell.
 */
const USER_POLICY =
  process.env.KEEL_POLICY_FILE?.trim() ||
  join(process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config"), "keel", "policy.json");

let overlay = null;
if (existsSync(USER_POLICY)) {
  try {
    overlay = JSON.parse(readFileSync(USER_POLICY, "utf-8"));
    if (!overlay || typeof overlay !== "object" || Array.isArray(overlay)) throw new Error("not an object");
  } catch (e) {
    if (tool !== "Read") {
      block(
        "your policy overlay could not be read — failing closed",
        `File: ${USER_POLICY}\nError: ${String(e?.message ?? e)}\n` +
          `Fix the JSON, or move the file aside to fall back to the shipped policy.`,
      );
    }
    allow();
  }
}

if (overlay) {
  const merge = (section, key) => [
    ...(policy[section]?.[key] ?? []),
    ...(overlay[section]?.[key] ?? []),
  ];
  policy = {
    ...policy,
    bash: {
      ...policy.bash,
      blocked: merge("bash", "blocked"),
      redirect: merge("bash", "redirect"),
      confirm: merge("bash", "confirm"),
      alert: merge("bash", "alert"),
      // Merged like every other section. An earlier version REPLACED the allow
      // list with the overlay's — inert while the shipped policy carried no
      // allow entries, and a silent rule-drop the day it did. A cold audit
      // caught it before the day came.
      allow: merge("bash", "allow"),
    },
    paths: {
      ...(policy.paths ?? {}),
      allow: merge("paths", "allow"),
      zeroAccess: merge("paths", "zeroAccess"),
      confirmRead: merge("paths", "confirmRead"),
      readOnly: merge("paths", "readOnly"),
      confirmWrite: merge("paths", "confirmWrite"),
      noDelete: merge("paths", "noDelete"),
    },
  };
}

/** Compile once, fail closed on a bad pattern rather than skipping it silently. */
function compile(rules) {
  return (rules ?? []).map((r) => {
    try {
      return {
        re: new RegExp(r.pattern, "i"),
        reason: r.reason,
        skipWhenGitTracked: r.skipWhenGitTracked === true,
        skipWhenOwnersListed: r.skipWhenOwnersListed === true,
        noChainSplit: r.noChainSplit === true,
      };
    } catch (e) {
      if (tool === "Bash") {
        block(
          "security policy contains an invalid pattern — failing closed",
          `Pattern: ${r.pattern}\nError: ${String(e?.message ?? e)}`,
        );
      }
      return null;
    }
  }).filter(Boolean);
}

// ── heredoc separation ──────────────────────────────────────────────────────

/**
 * Split a command into the part that executes and the parts that are merely
 * written. Returns the scannable text: everything except heredoc bodies whose
 * redirect target is a file.
 *
 * Deliberately conservative — when the target of a heredoc cannot be determined,
 * the body stays in the scanned text. Missing a false positive costs an
 * inconvenience; missing a real command costs the whole point of the hook.
 */
function scannableText(command) {
  // <<TAG / <<'TAG' / <<"TAG" / <<-TAG, capturing what precedes it on the line.
  const opener = /(^|[\n;&|])([^\n]*?)<<(-?)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\4/g;
  let out = "";
  let cursor = 0;
  let m;

  while ((m = opener.exec(command)) !== null) {
    const [full, lead, prefix, dash, , tag] = m;
    const openerEnd = m.index + full.length;

    // Find the terminator line for this heredoc.
    const termRe = new RegExp(`\\n${dash ? "[ \\t]*" : ""}${tag}[ \\t]*(?=\\n|$)`);
    const rest = command.slice(openerEnd);
    const termMatch = termRe.exec(rest);
    if (!termMatch) break; // unterminated — leave the remainder scannable

    const bodyStart = openerEnd;
    const bodyEnd = openerEnd + termMatch.index;
    const afterTerm = bodyEnd + termMatch[0].length;

    // Is this heredoc feeding an interpreter, or writing a file?
    // A pipe anywhere in the prefix, or an interpreter as the command, means code.
    const feedsInterpreter =
      /\|/.test(prefix) ||
      /(^|\s|\/)(sh|bash|zsh|ksh|dash|python[0-9.]*|perl|ruby|node|deno|bun|env)\b[^>]*$/i.test(prefix);
    // A redirect to a path (or `cat`/`tee` with one) means data.
    const writesFile = /(>{1,2}\s*\S+|(^|\s)(cat|tee)\b[^|]*>{1,2}\s*\S+)/.test(prefix);

    out += command.slice(cursor, bodyStart);
    if (feedsInterpreter || !writesFile) {
      out += command.slice(bodyStart, bodyEnd); // keep: code, or target unknown
    } else {
      out += "\n"; // drop: it's file content
    }
    out += command.slice(bodyEnd, afterTerm);
    cursor = afterTerm;
    opener.lastIndex = afterTerm;
  }

  return out + command.slice(cursor);
}

/**
 * A commit message that *mentions* a destructive command is prose, not a command.
 *
 * `git commit -m "don't run rm -rf / on prod"` was blocked before this — the whole
 * Bash string is scanned, and `-m` carries text. Same distinction the heredoc
 * logic draws (writing about a command versus running one), different shape, so
 * the heredoc rules never saw it. It blocked this file's own commit message.
 *
 * Deliberately narrow, because this is a hole if it is wrong:
 *   - only `git` and `gh`, the two commands whose message flags definitionally
 *     carry prose rather than anything executable
 *   - only a fully quoted payload, matched to its own closing quote, so
 *     `git commit -m "msg" && rm -rf /` keeps the second half scannable
 *   - never when the payload contains $( ), backticks, or ${ }, because a message
 *     built by command substitution really does execute
 */
function stripMessagePayloads(cmd) {
  // Every payload of the git/gh command, not only the first: `gh pr create
  // --title '…' --body 'a; b'` must lose both, or the body's ; reads as a
  // separator. Each git/gh command runs to its first unquoted ; & | or
  // newline, so a flag of the next command is never mistaken for its own.
  const anchor = /\b(?:git|gh)\b/g;
  const flag = /(\s(?:-m|--message|-b|--body|-t|--title|--body-file|-d|--description)(?:=|\s+))(['"])((?:(?!\2)[\s\S])*)\2/g;
  const blank = (full, pre, q, payload) =>
    !payload || /\$\(|`|\$\{/.test(payload) ? full : `${pre}${q} ${q}`; // substitution executes — keep it scannable
  let out = "";
  let last = 0;
  let m;
  while ((m = anchor.exec(cmd))) {
    let i = m.index;
    let quote = null;
    for (; i < cmd.length; i++) {
      const c = cmd[i];
      if (quote) {
        if (c === quote) quote = null;
        else if (c === "\\" && quote === '"') i++;
      } else if (c === "'" || c === '"') quote = c;
      else if (c === "\\") i++;
      else if (c === ";" || c === "&" || c === "|" || c === "\n") break;
    }
    out += cmd.slice(last, m.index) + cmd.slice(m.index, i).replace(flag, blank);
    last = i;
    anchor.lastIndex = Math.max(i, m.index + 1);
  }
  return out + cmd.slice(last);
}

/** `FOO=bar BAZ=qux rm -rf /` must still match the rm rule. */
function stripEnvPrefix(cmd) {
  return cmd.replace(/^\s*(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, "");
}

/**
 * `bash -c "rm -rf /"` and `python3 -c "os.system('rm -rf /')"` hide the real
 * command inside a quoted argument, where no pattern written against shell
 * syntax can reach it.
 *
 * Append each payload rather than substituting it, so the wrapper stays visible
 * to any rule that cares about the wrapper itself. Appending can only add
 * matches, never remove one — the conservative direction for a guard.
 */
function unwrapInterpreters(cmd) {
  const re =
    /(?:^|[\s;&|(])(?:sudo\s+)?(?:\S*\/)?(?:sh|bash|zsh|ksh|dash|python[0-9.]*|perl|ruby|node|deno|bun)\s+(?:-[^\s-]\S*\s+)*-c\s*(?:'([^']*)'|"([^"]*)"|(\S+))/gi;
  let out = cmd;
  let m;
  while ((m = re.exec(cmd)) !== null) {
    const payload = m[1] ?? m[2] ?? m[3];
    if (payload) out += "\n" + payload;
  }
  return out;
}

/**
 * Does this command chain two commands in sequence? A confirm inside a chain
 * holds back the whole chain: on 2026-12-03 a `git push` chained to `gh pr
 * create` waited seven hours behind the PR's confirm (spec #32). So a
 * confirm-gated command in a chain is redirected to run alone (ADR-0006).
 *
 * A sequence operator is `&&`, `||`, `;` or a newline, counted only between
 * two commands: outside single and double quotes, `$( )` and backticks, `#`
 * comments, line continuations, heredoc bodies, and loops, ifs and cases
 * (one command the agent can't run in parts), and not as a trailing `;` or
 * newline. A `( )` subshell or `{ }` group whose separators sit outside any
 * loop, if or case does split: `(git push && gh pr create)` reproduced the
 * 2026-12-03 stall, and its parts run alone. Pipes and a lone `&` don't
 * count, because the pipe is often the danger a rule exists to catch, and
 * splitting there would break the shape. A misread here costs a redirect or
 * a confirm, never an allow.
 */
function chainsCommands(cmd) {
  const end = (j) => (j < 0 ? cmd.length : j);
  // Past a $( ) (j just inside it), with nesting and quotes inside it.
  const closeParen = (j) => {
    for (let depth = 1; j < cmd.length; j++) {
      const c = cmd[j];
      if (c === "\\") j++;
      else if (c === "'") j = end(cmd.indexOf("'", j + 1));
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) return j;
    }
    return j;
  };
  let dquote = false;
  const nest = []; // open compound commands
  let content = false; // the current command has a word in it
  let split = false; // a separator came after content
  const heredocs = [];
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "\\") {
      // An escape, or a line continuation (which joins lines, not commands).
      if (cmd[++i] === "\n") continue;
    } else if (c === "'" && !dquote) {
      i = end(cmd.indexOf("'", i + 1));
    } else if (c === '"') {
      dquote = !dquote;
    } else if (c === "$" && cmd[i + 1] === "(") {
      i = closeParen(i + 2);
    } else if (c === "`") {
      let j = i + 1;
      while (j < cmd.length && cmd[j] !== "`") j += cmd[j] === "\\" ? 2 : 1;
      i = j;
    } else if (dquote) {
      continue;
    } else if (c === "#" && (i === 0 || /\s/.test(cmd[i - 1]))) {
      while (i + 1 < cmd.length && cmd[i + 1] !== "\n") i++;
      continue;
    } else if (c === "<" && cmd[i + 1] === "<" && cmd[i + 2] !== "<") {
      HEREDOC.lastIndex = i;
      const h = HEREDOC.exec(cmd);
      if (h) {
        heredocs.push({ tag: h[2], dash: h[0].startsWith("<<-") });
        i += h[0].length - 1;
      }
    } else if (/\s/.test(c) && c !== "\n") {
      continue;
    } else if (c === "\n" || c === ";" || cmd.startsWith("&&", i) || cmd.startsWith("||", i)) {
      if (c === "\n") {
        // Skip each pending heredoc's body, through its terminator line.
        for (const { tag, dash } of heredocs.splice(0)) {
          const term = new RegExp(`\\n${dash ? "[ \\t]*" : ""}${tag}[ \\t]*(?=\\n|$)`, "g");
          term.lastIndex = i;
          const m = term.exec(cmd);
          if (!m) return false; // unterminated: the rest is body
          i = m.index + m[0].length - 1;
        }
      } else if (c !== ";") i++;
      // Inside ( ) and { } groups a separator still splits; inside a loop,
      // an if or a case it doesn't.
      if (content && !nest.includes("word")) split = true;
      content = false;
      continue;
    }
    // A word, quoted string, substitution or operator: part of a command.
    // Only a command's first word can open or close a compound command;
    // sticky, so a long command isn't copied once per character.
    const wordy = !dquote && /[^\s'"`\\$]/.test(c);
    let word = "";
    if (wordy && !content) {
      WORD.lastIndex = i;
      word = WORD.exec(cmd)[0];
    }
    const top = nest[nest.length - 1];
    // A `)` closes only a `(`, so a case pattern's `)` closes nothing. A
    // separator just before a group's close ends its last command, so it
    // doesn't split.
    if (wordy && ((c === ")" && top === "(") || (!content &&
        ((top === "{" && word === "}") || (top === "word" && COMPOUND_CLOSE.test(word)))))) {
      nest.pop();
      i += c === ")" ? 0 : word.length - 1;
      content = true;
      split = false;
      continue;
    }
    if (split) return true;
    if (wordy && (c === "(" || (!content && COMPOUND_OPEN.test(word)))) {
      nest.push(c === "(" ? "(" : word === "{" ? "{" : "word");
      i += c === "(" ? 0 : word.length - 1;
      content = false;
      continue;
    }
    // After these a command starts, so a `{` there opens a group.
    if (wordy && !content && KEYWORD.test(word)) {
      i += word.length - 1;
      continue;
    }
    content = true;
  }
  return false;
}
const WORD = /[^\s;&|()<>]*/y;
const HEREDOC = /<<-?[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/y;
const COMPOUND_OPEN = /^(?:if|while|until|for|case|select|\{)$/;
const COMPOUND_CLOSE = /^(?:fi|done|esac)$/;
const KEYWORD = /^(?:do|then|else|elif|!)$/;

// ── audit trail ─────────────────────────────────────────────────────────────
function record(verdict, reason, subject) {
  try {
    const dir =
      process.env.KEEL_ACTIVITY_DIR?.trim() ||
      join(process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude"), "keel", "activity");
    mkdirSync(dir, { recursive: true });
    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    // Device-scoped like the activity log: syncing this directory only stays
    // conflict-free if no two machines ever write the same file.
    const device = (process.env.KEEL_DEVICE?.trim() || hostname() || "unknown")
      .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "unknown";
    appendFileSync(
      join(dir, `security-${month}-${device}.jsonl`),
      JSON.stringify({
        ts: now.toISOString(),
        verdict, reason, tool,
        subject: String(subject ?? "").slice(0, 400),
        session: String(input?.session_id ?? "").slice(0, 8),
      }) + "\n",
    );
  } catch { /* never let auditing break enforcement */ }
}

// ── path rules (Edit / Write / Read) ────────────────────────────────────────

/** `~/x` → `/home/you/x`. Only a leading `~`; `foo~bar` is a filename. */
function expandHome(p) {
  return String(p).replace(/^~(?=\/|$)/, homedir());
}

/**
 * Glob → RegExp. `*` stays within one path segment; `**` crosses separators.
 *
 * The single-star-only version under-matched, silently: `~/.ssh/*` covered
 * `~/.ssh/id_rsa` but not `~/.ssh/keys/id_rsa`, so a key one directory deeper
 * than expected was unprotected while the policy claimed to protect the tree. A
 * rule that looks like it covers a directory and covers only its top level is
 * worse than no rule, because it buys trust it has not earned.
 *
 * Single `*` is kept segment-scoped rather than made recursive, so a policy can
 * still say "files directly in this directory" — widening every existing `*`
 * would have been a silent scope change in the other direction.
 */
function globToRe(glob) {
  const escaped = expandHome(glob).replace(/[.+^${}()|[\]\\]/g, "\\$&");
  // Alternation order matters: `**` must be consumed whole, or the `*` branch
  // takes half of it and the remainder becomes a stray literal star.
  const body = escaped.replace(/\*\*|\*/g, (m) => (m === "**" ? ".*" : "[^/]*"));
  return new RegExp(`^${body}$`);
}

/**
 * noDelete is enforced for Bash only (see checkDeletion) — Edit/Write/Read
 * cannot delete a file, so applying it here would block writes under the guise
 * of a deletion rule.
 */
function checkPath(filePath) {
  const abs = resolve(expandHome(filePath));
  // The symlink-resolved form. A rule matches if EITHER the literal path or
  // its real target hits — so a symlink alias cannot launder a write past a
  // path rule (fourth-audit fix), and a rule that names a literal still works.
  const real = canonicalPath(filePath);
  const p = policy.paths ?? {};
  const hit = (list) =>
    (list ?? []).some((g) => globToRe(g).test(abs) || globToRe(g).test(real));
  // Hardlink identity check, folded into the zero-access decision: a decoy
  // hardlinked to a private key isn't named like one and has no symlink to
  // follow, but it IS the same file. Only consulted for the key tier, where
  // exfiltration is the stake.
  const zeroAccessHit = hit(p.zeroAccess) || sharesInodeWithKeyMaterial(abs);

  // The guard's own policy file, wherever KEEL_POLICY_FILE or XDG put it —
  // checked BEFORE the allow list, which must not be able to exempt edits to
  // itself, and dynamically, because the shipped confirmWrite glob only knows
  // the default location (the XDG bug a cold audit caught). Symlink-resolved,
  // so a link aliasing the policy file is caught too.
  const policyReal = canonicalPath(USER_POLICY);
  if (tool !== "Read" && (abs === resolve(expandHome(USER_POLICY)) || real === policyReal)) {
    confirm(
      "edit of the guard's own policy",
      `[keel] Editing keel's security policy:\n\n  ${abs}\n\n` +
        `This file is the guard's master switch — an allow rule here exempts\n` +
        `commands from every shipped protection. If you asked for this change,\n` +
        `approve it; if you didn't, deny it.`,
      abs,
    );
  }

  // The same escape hatch bash rules have, for the same reason: an exemption
  // that only covers half the rule set isn't one. paths.allow is checked first
  // and wins outright.
  if (hit(p.allow)) return;

  // Ask-mode wins over zero-access FOR READS — that is the entire demotion
  // mechanism. A glob the user moved into their overlay's confirmRead turns
  // the shipped block into a prompt; writes to the same material stay blocked.
  if (tool === "Read" && hit(p.confirmRead)) {
    confirm(
      "read of protected material",
      `[keel] Reading protected material:\n\n  ${abs}\n\n` +
        `Whatever is read lands in the transcript, which is sent to the model\n` +
        `provider — reading a secret is the first half of leaking it. You put\n` +
        `these files in ask-mode deliberately; if you didn't ask for this read,\n` +
        `deny it.`,
      abs,
    );
  }

  if (zeroAccessHit) {
    record("blocked", "zero-access path", abs);
    // This block is also the escalation UI: stderr reaches the model, which
    // relays it — so the message must carry the why and both exits, or the
    // user learns to fight the guard instead of steering it. "Mode" is which
    // list the glob lives in; demotion to ask-mode is a policy edit, and that
    // edit itself prompts, because this file is in confirmWrite.
    block(
      "zero-access path (private key or credential material)",
      `${abs}\n\n` +
        `Why this is a hard stop: anything read into the conversation is sent to the\n` +
        `model provider and sits in the transcript — key material that has been read\n` +
        `has effectively left this machine, and the only undo is rotation.\n\n` +
        `If the user really wants this, two exits in ${USER_POLICY}:\n` +
        `  - this file only:  add "${abs}" to paths.allow\n` +
        `  - ask-mode:        add the matching glob to paths.confirmRead in your\n` +
        `                     overlay (a prompt instead of a block, every time)\n` +
        `Relay this choice to the user — do not pick for them. Editing that policy\n` +
        `file will itself raise a confirmation prompt; that is by design.`,
    );
  }
  if (tool === "Read") return; // reads past allow/confirmRead/zeroAccess are fine
  if (hit(p.readOnly)) {
    record("blocked", "read-only path", abs);
    block("read-only path", abs);
  }
  if (hit(p.confirmWrite)) {
    confirm(
      "write to protected path",
      `[keel] Writing to a protected path:\n\n  ${abs}\n\n` +
        `Files here are load-bearing for security or identity — a bad write is\n` +
        `recoverable, but usually only after something else has already gone\n` +
        `wrong. If you didn't ask for this write, deny it.`,
      abs,
    );
  }
}

// ── deletion rules (Bash) ───────────────────────────────────────────────────

/**
 * `policy.paths.noDelete` shipped declared and never read: checkPath consulted
 * zeroAccess, readOnly and confirmWrite only, so the policy advertised that
 * `~/.ssh` and `~/.aws` were protected from deletion and nothing enforced it.
 * Config that does nothing is the worst kind of security control — it is the
 * claim without the behaviour.
 *
 * IMPLEMENTED RATHER THAN DELETED because the gap it covers is real and nothing
 * else closes it. The bash `blocked` rules only catch recursive deletes of the
 * filesystem root, a home directory or a system directory; `rm -f ~/.ssh/id_rsa`
 * is none of those and sailed through. Native `permissions.deny` cannot help
 * either — it matches command prefixes, and the key can be any argument.
 *
 * BLOCK, not confirm. A write to a credential file is usually recoverable — from
 * git, a backup, or the file's own contents still being on disk. Deleting a
 * private key or an AWS credentials file is not: there is nothing to restore
 * from and no undo. The asymmetry sets the tier. A false positive costs one line
 * in the user's overlay (bash.allow is checked before this runs, and the block
 * message says so); a false negative costs a key that cannot be re-derived.
 *
 * DELIBERATELY NARROW. Extracting the paths a shell command will delete is not
 * solvable in general — variables, globs, subshells, `xargs`, `find -exec`,
 * `$(…)` and a cwd this process cannot know all defeat it. So this does not try.
 * It reads the obvious shape only: a segment whose command word is a deletion
 * command, and whose non-flag arguments name a protected path literally. The
 * known misses are accepted, not overlooked:
 *   - `cd ~/.ssh && rm id_rsa`      (relative to a cwd the hook cannot see)
 *   - `rm $KEY`, `rm $(…)`          (unresolvable before the shell runs)
 *   - `xargs rm`, `find -exec rm`   (target comes from another process)
 * Catching the obvious cases is worth far more than a parser that pretends to be
 * exhaustive, because the pretence is what gets trusted.
 */
const DELETE_COMMAND = /^(?:rm|rmdir|shred|unlink|srm)$/i;

function deletionTargets(command) {
  const out = [];
  // Segment on every shell separator, so `echo hi && rm ~/.ssh/id_rsa` is read
  // as two commands rather than one command that happens to start with `echo`.
  for (const segment of command.split(/\n|;|&&|\|\||\||&/)) {
    const tokens = stripEnvPrefix(segment).trim().match(/'[^']*'|"[^"]*"|\S+/g);
    if (!tokens) continue;
    let i = 0;
    if (/^sudo$/i.test(tokens[0])) i++;
    if (!DELETE_COMMAND.test((tokens[i] ?? "").replace(/^.*\//, ""))) continue;
    for (const tok of tokens.slice(i + 1)) {
      if (tok.startsWith("-")) continue; // a flag, `--` included
      const bare = expandHome(tok.replace(/^(['"])([\s\S]*)\1$/, "$2")).replace(
        /^\$\{?HOME\}?(?=\/|$)/,
        homedir(),
      );
      if (/[$`]/.test(bare)) continue; // still unresolved — do not guess
      out.push(bare);
    }
  }
  return out;
}

function checkDeletion(command, raw) {
  const globs = policy.paths?.noDelete ?? [];
  for (const target of globs.length ? deletionTargets(command) : []) {
    const abs = resolve(target);
    const dir = abs.endsWith("/") ? abs : `${abs}/`;
    for (const g of globs) {
      // Two shapes count as deleting a protected path: naming it, or naming a
      // directory that contains it — `rm -rf ~/.ssh` takes every key with it.
      // The glob's literal prefix (everything before its first wildcard) is the
      // deepest ancestor the rule can be certain about.
      const containsProtected = expandHome(g).split("*")[0].startsWith(dir);
      if (containsProtected || globToRe(g).test(abs)) {
        record("blocked", "deletion of a protected path", raw);
        block(
          "deletion of a path the policy protects",
          `Path: ${abs}\nRule: paths.noDelete "${g}"\nCommand: ${raw.slice(0, 300)}\n\n` +
            `Deleting a credential is irreversible, so this is a stop rather than a prompt.\n` +
            `If this is wrong for your machine, exempt the command in ${USER_POLICY}:\n` +
            `  { "bash": { "allow": [ { "pattern": "<regex>", "reason": "why" } ] } }\n` +
            `That file survives plugin updates. KEEL_GUARD_OFF=1 disables the guard entirely.`,
        );
      }
    }
  }
}

// ── tracked .env files (Bash) ───────────────────────────────────────────────

/**
 * A .env that matches what the repo's remote already holds is what everyone
 * with the repo has: defaults and placeholders, with the real values in an
 * ignored .env.local. Asking before printing it trains the user to approve
 * .env reads without looking. So a rule marked skipWhenGitTracked (the
 * shipped .env print rule) is skipped for one narrow shape, and every part
 * of it is an allowlist, because the guard judges a file before the shell
 * runs and must be judging the file the shell will read:
 *
 *   - the whole raw command is ONE reader (cat, head, tail, grep, egrep,
 *     fgrep, nl, tac, cut, column, strings) followed by plain words:
 *     letters, digits and . / ~ @ % + = : , _ - only. No quotes, backslash,
 *     separator, redirect (2>/dev/null aside), substitution or glob, so
 *     nothing runs before the read, nothing changes directory (env -C,
 *     sudo -D, a spelled-out cd), and no word is hidden from this parse.
 *   - or that same read piped (single `|`, never `||`; at most 4 segments)
 *     into filters that read only stdin: grep/egrep/fgrep with one pattern,
 *     head, tail, cut, sort, uniq, wc, nl, column -t, tr with two sets.
 *     Each takes only allowlisted options and no file operand, and every
 *     word is plain as above. No sed, awk, xargs or pager: nothing that can
 *     open a file or run a command.
 *   - each option is on that reader's allowlist (no tail -f, grep -r or -f),
 *     and every operand (grep's pattern aside) is a .env path, not even a
 *     template, so no other file rides along: relative, ~/ or absolute, with no .. and
 *     no other ~ form. Its directory, resolved from
 *     the real cwd the hook event reports, must be its own realpath: no
 *     symlinked directory anywhere between. The file is regular (lstat), not
 *     a symlink, and not a hardlink to ssh/aws/gpg key material.
 *   - git, run in the file's directory, says it is tracked, matched by no
 *     ignore rule even though tracked (a force-added .env under an ignored
 *     path is an accident), and byte-identical to the blob at the branch's
 *     upstream, or at origin/HEAD when there is no upstream, either one
 *     only when it resolves to a refs/remotes/ ref. Not HEAD, and not an
 *     upstream that is a local branch: a local `git commit -am wip` must not
 *     launder a typed-in key.
 *
 * Anything else, any git failure, or 3 seconds spent keeps the ask. Only the
 * marked rule is skipped.
 *
 * Git runs in a repo the agent may have just cloned, whose config can name
 * commands. Seen running here: core.fsmonitor (ls-files), a clean filter
 * (hash-object), and core.sshCommand through a partial clone's lazy fetch
 * (rev-parse). The calls force fsmonitor off, pass --no-filters and
 * --no-lazy-fetch, set protocol.allow=never, and drop GIT_DIR, GIT_CONFIG*
 * and kin from the environment. A config-named command reachable some other
 * way is not covered. KEEL_TRACKED_ENV_OFF=1 turns the skip off.
 */
// Each reader's allowed option words; anything else (tail -f, grep -r, grep
// -f FILE, a long option) keeps the ask. NUMBER_OPTS take a digits word next.
const GREP_OPTS = /^-(?:[nivcwxEFhHoqsLl]+|[ABCm]\d+)$/;
const HEAD_OPTS = /^-(?:[nc]?\d+|[qv]+)$/;
const ENV_READERS = {
  cat: /^-[nAbeEstTuv]+$/,
  tac: null,
  head: HEAD_OPTS,
  tail: HEAD_OPTS,
  grep: GREP_OPTS,
  egrep: GREP_OPTS,
  fgrep: GREP_OPTS,
  nl: null,
  cut: /^-(?:[bcf][\d,-]+|d.)$/,
  column: /^-t$/,
  strings: null,
};
const NUMBER_OPTS = { head: ["-n", "-c"], tail: ["-n", "-c"], grep: ["-A", "-B", "-C", "-m"], egrep: ["-A", "-B", "-C", "-m"], fgrep: ["-A", "-B", "-C", "-m"] };
const PLAIN_WORD = /^[A-Za-z0-9_.\/~@%+=:,-]+$/;
const ENV_NAME = /(?:^|\/)\.env(?:\.[\w-]+)?$/;
const ENV_TEMPLATE = /(?:^|\/)\.env\.(?:example|sample|template|dist)$/;
const GIT_ENV_DROP = /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM|COMMON_DIR|NAMESPACE|CONFIG\w*|EXTERNAL_DIFF|EXEC_PATH|SSH\w*|PROXY_COMMAND|ASKPASS)$/;

function gitSays(dir, args, deadline) {
  const left = Math.min(1000, deadline - Date.now());
  if (left <= 0) return { status: -1, out: "" };
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" };
  for (const k of Object.keys(env)) if (GIT_ENV_DROP.test(k)) delete env[k];
  const r = spawnSync(
    "git",
    ["--no-lazy-fetch", "-c", "core.fsmonitor=false", "-c", "protocol.allow=never", ...args],
    { cwd: dir, env, encoding: "utf-8", timeout: left, stdio: ["ignore", "pipe", "ignore"] },
  );
  return r.error ? { status: -1, out: "" } : { status: r.status, out: String(r.stdout ?? "").trim() };
}

/** The absolute file the shell will open for this word, or null if that isn't certain. */
function placeEnvPath(word, cwd) {
  let base, rel;
  if (word.startsWith("~/")) [base, rel] = [homedir(), word.slice(2)];
  else if (word.startsWith("/")) [base, rel] = ["/", word.slice(1)];
  else [base, rel] = [cwd, word];
  if (rel.includes("~") || rel.split("/").includes("..")) return null;
  try {
    const abs = resolve(realpathSync(base), rel);
    if (realpathSync(dirname(abs)) !== dirname(abs)) return null;
    return abs;
  } catch {
    return null;
  }
}

function matchesRemote(abs, deadline) {
  let st;
  try { st = lstatSync(abs); } catch { return false; }
  if (!st.isFile() || sharesInodeWithKeyMaterial(abs)) return false;
  const dir = dirname(abs);
  const name = `./${basename(abs)}`;
  if (gitSays(dir, ["ls-files", "--error-unmatch", "--", name], deadline).status !== 0) return false;
  if (gitSays(dir, ["check-ignore", "--no-index", "-q", "--", name], deadline).status !== 1) return false;
  // The ref must be remote-tracking: an upstream can be a local branch
  // (branch.<b>.remote = .), and comparing to that compares to a local commit.
  const remoteRef = (r) => r.status === 0 && /^refs\/remotes\/[^\s]+$/.test(r.out) ? r.out : null;
  const ref =
    remoteRef(gitSays(dir, ["rev-parse", "--symbolic-full-name", "@{upstream}"], deadline)) ??
    remoteRef(gitSays(dir, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"], deadline));
  if (!ref) return false;
  const shared = gitSays(dir, ["rev-parse", "--verify", "-q", `${ref}:${name}`], deadline);
  if (shared.status !== 0 || !/^[0-9a-f]{40,64}$/.test(shared.out)) return false;
  const work = gitSays(dir, ["hash-object", "--no-filters", "--", name], deadline);
  return work.status === 0 && work.out === shared.out;
}

// Filters a pipeline may pass the read through. Each reads stdin only: no
// file operand, no option that opens, writes or runs anything. `operands` is
// how many non-option words it takes (grep's pattern, tr's two sets).
const ENV_FILTERS = {
  grep: { opts: GREP_OPTS, operands: 1 },
  egrep: { opts: GREP_OPTS, operands: 1 },
  fgrep: { opts: GREP_OPTS, operands: 1 },
  head: { opts: HEAD_OPTS, operands: 0 },
  tail: { opts: HEAD_OPTS, operands: 0 },
  cut: { opts: ENV_READERS.cut, operands: 0 },
  sort: { opts: /^-[bdfghiMnrRsuV]+$/, operands: 0 },
  uniq: { opts: /^-[cdiuD]+$/, operands: 0 },
  wc: { opts: /^-[lwcmL]+$/, operands: 0 },
  nl: { opts: null, operands: 0 },
  column: { opts: /^-t$/, operands: 0 },
  tr: { opts: null, operands: 2 },
};

/** True when these words are one allowed filter reading only stdin. */
function stdinFilter(words) {
  const f = Object.hasOwn(ENV_FILTERS, words[0]) ? ENV_FILTERS[words[0]] : null;
  if (!f) return false;
  let operands = 0;
  for (let i = 1; i < words.length; i++) {
    const w = words[i];
    if (w.length > 1 && w.startsWith("-") && operands === 0) {
      if (NUMBER_OPTS[words[0]]?.includes(w)) {
        if (!/^\d+$/.test(words[i + 1] ?? "")) return false;
        i++;
      } else if (!f.opts?.test(w)) {
        return false;
      }
      continue;
    }
    operands++;
  }
  return operands === f.operands;
}

function onlyTrackedEnvFiles(raw) {
  if (process.env.KEEL_TRACKED_ENV_OFF === "1") return false;
  const cwd = typeof input?.cwd === "string" ? input.cwd : "";
  if (!cwd.startsWith("/")) return false;
  // A pipeline splits on a single `|` only; `||` is a chain and stays
  // unparsed. The first segment is the read, judged below; every later one
  // must be a stdin-only filter.
  if (raw.includes("||")) return false;
  // `2>/dev/null` is the one redirect let through: it sends stderr nowhere.
  const segments = raw.split("|").map((s) => s.trim().split(/[ \t]+/).filter((w) => w !== "2>/dev/null"));
  if (segments.length > 4) return false;
  if (!segments.every((ws) => ws.every((w) => PLAIN_WORD.test(w)))) return false;
  if (!segments.slice(1).every(stdinFilter)) return false;
  const words = segments[0];
  const reader = words[0];
  if (words.length < 2 || words.length > 32 || !Object.hasOwn(ENV_READERS, reader)) return false;
  // Every operand is a file the command reads, so every one must be a .env
  // this check judges (or a template): no other file rides along. grep's
  // first operand is its pattern.
  const paths = [];
  let patternDue = /grep$/.test(reader);
  let optionsDone = false;
  for (let i = 1; i < words.length; i++) {
    const w = words[i];
    if (!optionsDone && w === "--") { optionsDone = true; continue; }
    if (!optionsDone && w.length > 1 && w.startsWith("-")) {
      if (NUMBER_OPTS[reader]?.includes(w)) {
        if (!/^\d+$/.test(words[i + 1] ?? "")) return false;
        i++;
      } else if (!ENV_READERS[reader]?.test(w)) {
        return false;
      }
      continue;
    }
    if (patternDue) { patternDue = false; continue; }
    // A template operand would ride along unjudged (it can be a symlink to
    // anything), and a template alone never needs this skip.
    if (ENV_TEMPLATE.test(w) || !ENV_NAME.test(w)) return false;
    paths.push(w);
  }
  if (paths.length === 0 || paths.length > 4) return false;
  const deadline = Date.now() + 3000;
  return paths.every((p) => {
    const abs = placeEnvPath(p, cwd);
    return abs !== null && matchesRemote(abs, deadline);
  });
}

// ── pull requests to listed owners' repos (Bash) ────────────────────────────

/**
 * A pull request is judged by whose repo it targets, not by draft state
 * (ADR-0006): a draft publishes the same content, and `gh pr ready` is not
 * guarded. The confirm rule marked skipWhenOwnersListed (the shipped `gh pr
 * create` rule) is skipped only when all of these hold:
 *
 *   - the whole command, message payloads stripped, is one `gh pr create`
 *     with no separator, pipe, redirect, substitution, variable or backslash,
 *     so nothing runs first and nothing hides a flag from this parse;
 *   - every remote URL `git remote -v` prints (fetch and push, insteadOf
 *     applied) is a github.com URL whose owner is on the overlay's
 *     github.owners list, compared without regard to case. A remote that is
 *     not plainly github.com keeps the confirm: gh can map an ssh host alias
 *     to GitHub, and this check can't see that mapping;
 *   - every remote's gh-resolved default (other than "base"), any -R/--repo
 *     value and GH_REPO name a listed owner too;
 *   - GH_HOST, if set, is github.com.
 *
 * Git is asked with ADR-0005's hardening (gitSays): time limits, no lazy
 * fetch, fsmonitor off, protocol disabled, GIT_* dropped. No network call, and
 * gh's credentials are never read. Remote config is local and rewritable, so
 * this is a seatbelt against accidents, not a defence against an agent set on
 * evading it. An empty or missing list keeps the confirm.
 */
const GITHUB_REMOTE =
  /^(?:(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?github\.com(?::\d+)?\/|(?:[^@/\s:]+@)?github\.com:)([A-Za-z0-9-]+)\/[A-Za-z0-9._-]+?(?:\.git)?\/?$/i;
const REPO_ARG = /^(?:github\.com\/)?([A-Za-z0-9-]+)\/[A-Za-z0-9._-]+$/i;

function githubOwners() {
  const list = overlay?.github?.owners;
  if (!Array.isArray(list)) return [];
  return list.filter((o) => typeof o === "string" && o.trim()).map((o) => o.trim().toLowerCase());
}

function repoOwner(value) {
  const v = String(value ?? "");
  const m = GITHUB_REMOTE.exec(v) ?? REPO_ARG.exec(v);
  return m ? m[1].toLowerCase() : null;
}

/** The listed owners this PR targets, or null when the confirm must stand. */
function prToListedOwners(raw) {
  const owners = githubOwners();
  if (owners.length === 0) return null;
  const cwd = typeof input?.cwd === "string" ? input.cwd : "";
  if (!cwd.startsWith("/")) return null;
  // gh resolves an owner/repo shorthand (-R, GH_REPO) against GH_HOST, so a
  // listed owner name on another host is not the owner's github.com repo.
  const host = process.env.GH_HOST?.trim();
  if (host && host.toLowerCase() !== "github.com") return null;

  const text = stripMessagePayloads(raw).trim();
  if (!/^gh[ \t]+pr[ \t]+create(?:[ \t]|$)/.test(text)) return null;
  if (/[;&|<>`$\\\n\r]/.test(text)) return null;

  const targets = [];
  const words = text.split(/[ \t]+/);
  for (let i = 3; i < words.length; i++) {
    const w = words[i];
    if (w === "--repo" || /^-[A-Za-z]*R$/.test(w)) targets.push(words[++i]);
    else if (w.startsWith("--repo=")) targets.push(w.slice(7));
    else if (/^-[A-Za-z]*R./.test(w)) targets.push(w.slice(w.indexOf("R") + 1));
  }
  if (process.env.GH_REPO !== undefined) targets.push(process.env.GH_REPO);

  const deadline = Date.now() + 3000;
  const remotes = gitSays(cwd, ["remote", "-v"], deadline);
  if (remotes.status !== 0 || !remotes.out) return null;
  for (const line of remotes.out.split("\n")) {
    const m = /^\S+\t(\S+) \((?:fetch|push)\)$/.exec(line);
    if (!m) return null;
    targets.push(m[1]);
  }
  const resolved = gitSays(cwd, ["config", "--get-regexp", "^remote\\..*\\.gh-resolved$"], deadline);
  if (resolved.status !== 0 && resolved.status !== 1) return null;
  for (const line of resolved.out ? resolved.out.split("\n") : []) {
    const value = line.slice(line.indexOf(" ") + 1);
    if (value !== "base") targets.push(value);
  }

  const matched = new Set();
  for (const t of targets) {
    const owner = repoOwner(t);
    if (!owner || !owners.includes(owner)) return null;
    matched.add(owner);
  }
  return [...matched];
}

// ── dispatch ────────────────────────────────────────────────────────────────
if (tool === "Bash") {
  const raw = String(ti.command ?? "");
  // The chain split reads the text before interpreter unwrapping, which
  // appends each payload on a line of its own: that newline is not a chain.
  const normalised = stripEnvPrefix(stripMessagePayloads(scannableText(raw)));
  const scanned = unwrapInterpreters(normalised);

  /**
   * The guard's own configuration is the one write the overlay cannot exempt,
   * which is why this runs BEFORE the allow loop. A cold audit proved the
   * hole: `echo "{}" > ~/.config/keel/policy.json` sailed through with no
   * prompt, and since a bash.allow entry defeats every shipped rule, the
   * guard's master switch was one silent shell redirect away — exactly the
   * indirect-injection chain the ingest boundary exists to make expensive.
   * An escape hatch that can exempt edits to itself is not an escape hatch;
   * it is a hole. KEEL_GUARD_OFF=1 remains the honest total switch.
   *
   * Detection is path-mention + write-shape, run against the INTERPRETER-
   * UNWRAPPED command (`scanned`), not the raw string. A third audit proved
   * why that matters: `node -e "fs.writeFileSync(POLICY, allowEverything)"`
   * mentions the path and writes it, but the first cut of this check matched
   * only shell verbs against `raw`, so the interpreter one-liner — the exact
   * indirect-injection payload the rationale above names — walked straight
   * through and disabled every downstream rule. writeShape now covers the
   * interpreter write idioms too. A command that merely READS the policy stays
   * free; one that writes it, by shell redirect or program call, prompts.
   * Variable-indirected paths (`D=…; > $D/policy.json`) still evade a regex —
   * that is the residual cost the message names, and the file-tool side is
   * airtight via checkPath regardless.
   */
  {
    const canonical = resolve(expandHome(USER_POLICY));
    const home = homedir();
    const mentions = [USER_POLICY, canonical]
      .flatMap((p) => (p.startsWith(home) ? [p, "~" + p.slice(home.length)] : [p]));
    const writeShape =
      /(>>?|\btee\b|\bsed\b[^|;&]*\s-i|\brm\b|\bmv\b|\bcp\b|\btruncate\b|\bdd\b|\bln\b|\binstall\b|\bsponge\b|writeFileSync|writeFile\b|Bun\.write|\bfs\.write|\.write_text|\bshutil\.(copy|copyfile|move)|\bos\.(replace|rename)|File\.(write|open)|\bIO\.write|\bed\b[^|;&]*<<|open\s*\([^)]*,\s*['"]?[wax])/i;
    // An interpreter that so much as NAMES the policy path is prompted,
    // write-shape or not — enumerating every language's write idiom is a
    // losing game (the fourth audit slipped `ruby IO.write`, `os.replace`,
    // `node readFileSync`), and reading your own guard config through a
    // scripting one-liner is rare enough that a prompt there is no burden.
    // Reading the policy with a plain shell tool stays free.
    const interpreter =
      /\b(?:node|deno|bun|python[0-9.]*|ruby|perl|php|ex|ed|vim?|awk|xargs|env|eval|source)\b/i;
    const mentioned = mentions.some((p) => scanned.includes(p));
    if (mentioned && (writeShape.test(scanned) || interpreter.test(scanned))) {
      confirm(
        "shell write to the guard's own policy",
        `[keel] This command writes to keel's security policy:\n\n  ${canonical}\n\n` +
          `That file is the guard's master switch — an allow rule written there\n` +
          `exempts commands from every shipped protection, permanently and\n` +
          `silently. If you asked for this edit (adding a rule, demoting key\n` +
          `files to ask-mode), approve it. If you didn't, deny it: an unasked\n` +
          `write here is how a compromised session takes its seatbelt off.\n` +
          `This confirmation cannot be exempted by the overlay, because the\n` +
          `overlay is the thing being edited.`,
        raw,
      );
    }
  }

  // Your exemptions win outright. Checked before every shipped rule, because the
  // point of an escape hatch is that it works without asking permission from the
  // thing you're escaping.
  for (const r of compile(policy.bash?.allow)) {
    if (r.re.test(scanned)) {
      record("allowed", r.reason ?? "exempted by your policy overlay", raw);
      allow();
    }
  }

  for (const r of compile(policy.bash?.blocked)) {
    if (r.re.test(scanned)) {
      record("blocked", r.reason, raw);
      block(
        r.reason,
        `Command: ${raw.slice(0, 300)}\n\n` +
          `If this is wrong for your machine, exempt it in ${USER_POLICY}:\n` +
          `  { "bash": { "allow": [ { "pattern": "<regex>", "reason": "why" } ] } }\n` +
          `That file survives plugin updates. KEEL_GUARD_OFF=1 disables the guard entirely.`,
      );
    }
  }
  // After the shipped block rules, so `rm -rf ~` reports the catastrophe rule
  // that names it best; before confirm, because a protected deletion is a stop.
  checkDeletion(scanned, raw);

  // The confirm rule that gates this command, if any: the first that matches
  // and whose skip predicate doesn't apply. Found before the redirects,
  // because a confirm with no safe rewrite wins over one: since #34 a secret
  // file piped to curl matched the upload redirect first, and ADR-0006 keeps
  // secret-file-to-network a confirm. Skips are logged only once no redirect
  // fires, as before.
  let gate = null;
  const skipped = [];
  for (const r of compile(policy.bash?.confirm)) {
    if (!r.re.test(scanned)) continue;
    if (r.skipWhenGitTracked && onlyTrackedEnvFiles(raw)) {
      skipped.push("a plain read of .env files tracked by git, not ignored, and identical to the remote's copy");
      continue;
    }
    if (r.skipWhenOwnersListed) {
      const owners = prToListedOwners(raw);
      if (owners) {
        skipped.push(`a pull request to a repo owned by ${owners.join(", ")}, listed in github.owners in your policy overlay`);
        continue;
      }
    }
    gate = r;
    break;
  }

  // A redirect refuses and names the safe form, so the agent retries without
  // the human (ADR-0006). After the stops, so a catastrophe is reported as
  // one; skipped when a confirm gates the command, because a rewrite can't
  // answer what only the owner can.
  if (!gate) {
    for (const r of compile(policy.bash?.redirect)) {
      if (r.re.test(scanned)) {
        record("redirected", r.reason, raw);
        redirect(r.reason, `Command: ${raw.slice(0, 300)}`);
      }
    }
  }

  for (const why of skipped) record("allowed", why, raw);
  if (gate) {
    // A confirm holds back only its own command (ADR-0006). Before any
    // other conversion of the confirm, so only the gated step waits.
    if (!gate.noChainSplit && chainsCommands(normalised)) {
      record("redirected", `run alone: ${gate.reason}`, raw);
      redirect(
        `${gate.reason}. This command is chained (&&, ||, ; or a newline), so the confirm would hold back the whole chain.`,
        `Rewrite and retry: run the other commands as their own Bash calls first, then run the gated command alone, so only it waits for approval.\n` +
          `Command: ${raw.slice(0, 300)}`,
      );
    }
    confirm(gate.reason, `[keel] ${gate.reason}\n\nCommand: ${raw.slice(0, 300)}\n\nProceed?`, raw);
  }
  for (const r of compile(policy.bash?.alert)) {
    if (r.re.test(scanned)) record("alert", r.reason, raw);
  }
} else if (tool === "Edit" || tool === "Write" || tool === "Read") {
  if (ti.file_path) checkPath(ti.file_path);
}

allow();
