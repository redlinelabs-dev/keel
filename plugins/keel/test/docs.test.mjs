// docs.test.mjs — the docs may not claim a surface keel no longer has.
//
// The failure this catches has already happened once: the sync layer was removed
// (1d19d66) and MEMORY-ARCHITECTURE.md went on describing `sync.mjs` and
// `keel join` as working for three days. Nothing broke loudly — the docs just
// went quietly false, which DOCUMENTED-SURFACES.md calls worse than saying
// nothing. Per ADR-0001, a teardown must ship with the check that would notice;
// this is that check, retroactively.
//
// Scope is deliberately narrow: claims the docs make about keel's *own* surface —
// `keel <subcommand>` invocations and *.mjs files. Prose about removed things in
// the past tense doesn't match either pattern, so history stays writable.

import "./hermetic.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

// Every doc a user might read. Worktrees and node_modules are not under these.
const docFiles = [
  join(root, "README.md"),
  ...readdirSync(join(root, "docs"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => join(root, "docs", f)),
  ...readdirSync(join(root, "docs", "adr"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => join(root, "docs", "adr", f)),
  ...readdirSync(join(root, "plugins", "keel", "skills"))
    .map((d) => join(root, "plugins", "keel", "skills", d, "SKILL.md"))
    .filter((f) => existsSync(f)),
];

// The real command set, parsed from the dispatch — not a second list to drift.
const cli = readFileSync(join(root, "plugins", "keel", "bin", "keel"), "utf8");
const commands = new Set(
  [...cli.matchAll(/^\s*case "([a-z-]+)":/gm)].map((m) => m[1]),
);
commands.add("help");

// A subcommand claim is `keel` in invocation position: an inline code span or a
// fenced-block line that *starts* with it. Prose — even inside a code block,
// like "put keel on your PATH" — is not a claim about a subcommand.
function invocations(markdown) {
  const fencedLines = [...markdown.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)]
    .flatMap((m) => m[1].split("\n"))
    .map((line) => line.replace(/^\s*(?:\$ |bash )?/, ""));
  const inline = [...markdown.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
  return [...fencedLines, ...inline].filter((s) => s.startsWith("keel "));
}

test("every `keel <subcommand>` the docs mention exists in the CLI", () => {
  assert.ok(commands.size > 1, "failed to parse the command set from bin/keel");
  for (const file of docFiles) {
    for (const line of invocations(readFileSync(file, "utf8"))) {
      const [, word] = line.match(/^keel ([a-z-]+)/) ?? [];
      if (!word) continue; // `keel --help`, bare flags
      assert.ok(
        commands.has(word),
        `${file.slice(root.length + 1)} mentions \`keel ${word}\`, ` +
          `which bin/keel does not dispatch (has: ${[...commands].join(", ")})`,
      );
    }
  }
});

// "Recall now comes from an MCP memory server" sat in DOCUMENTED-SURFACES.md
// after recall came from a hook, and MEMORY-ARCHITECTURE.md called that hook
// "unused" on the branch that shipped it. Both are the same sentence shape: a
// rollout narrated in the present tense, true on the day it was written and
// unfalsifiable afterwards because nothing re-reads it. Durable docs describe
// how the thing works; "now" and "no longer" belong in commit messages, where
// the date travels with them. ADRs are point-in-time by design and history
// sections written in the past tense ("used to ship") name their own tense, so
// neither is matched.
test("durable docs describe the system, not its rollout", () => {
  const rollout =
    /\b(?:now|no longer) (?:comes|come|stores?|uses?|reads?|writes?|runs?|ships?|lives?|does|do|supports?|requires?|accepts?|handles?)\b/i;
  for (const file of docFiles) {
    if (file.includes(`${join("docs", "adr")}${"/"}`)) continue;
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      assert.ok(
        !rollout.test(line),
        `${file.slice(root.length + 1)}:${i + 1} narrates a rollout — say how it works today, ` +
          `and leave "now"/"no longer" to the commit message: ${line.trim()}`,
      );
    });
  }
});

// A cold review (2026-07-30) found the README naming one skill while four
// shipped, and three version numbers disagreeing — drift the original two
// checks were too narrow to see. Same disease, wider net.
// Widened 2026-09-17: it walked one plugin's skills, and the second plugin to
// ship one (keel-reflect's `retain`) would have gone unmentioned with the test
// still green — the same drift one directory over.
test("every skill keel ships is named in the README", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  for (const plugin of readdirSync(join(root, "plugins"))) {
    const dir = join(root, "plugins", plugin, "skills");
    if (!existsSync(dir)) continue;
    for (const skill of readdirSync(dir)) {
      assert.ok(
        new RegExp(`\\b${skill}\\b`).test(readme),
        `README.md never mentions the \`${skill}\` skill from ${plugin} — the box says less than it holds`,
      );
    }
  }
});

test("the marketplace, the plugin, and the README agree on a version", () => {
  const plugin = JSON.parse(
    readFileSync(join(root, "plugins", "keel", ".claude-plugin", "plugin.json"), "utf8"),
  );
  const marketplace = JSON.parse(
    readFileSync(join(root, ".claude-plugin", "marketplace.json"), "utf8"),
  );
  assert.equal(
    marketplace.metadata?.version,
    plugin.version,
    "marketplace.json and plugin.json disagree on the version",
  );
  const [major, minor] = plugin.version.split(".");
  assert.match(
    readFileSync(join(root, "README.md"), "utf8"),
    new RegExp(`\\*\\*Status:\\*\\* v${major}\\.${minor}\\b`),
    `README status line does not say v${major}.${minor}`,
  );
});

test("every *.mjs file the docs mention exists in the repo", () => {
  const mjsDirs = [
    join(root, "plugins", "keel", "hooks"),
    join(root, "plugins", "keel", "test"),
    join(root, "scripts"),
  ];
  const shipped = new Set(
    mjsDirs.flatMap((d) =>
      existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".mjs")) : [],
    ),
  );
  for (const file of docFiles) {
    const text = readFileSync(file, "utf8");
    for (const [raw] of text.matchAll(/[\w*.-]+\.mjs\b/g)) {
      if (raw.includes("*")) continue; // globs like *.test.mjs claim nothing
      const name = raw.replace(/^[.-]+/, "");
      assert.ok(
        shipped.has(name),
        `${file.slice(root.length + 1)} mentions ${name}, which does not exist`,
      );
    }
  }
});

// Phrases a cold audit (2026-07-30) proved false, graded 4/10 on faithfulness
// of guarantees. Each was fixed once; this keeps them fixed. Per ADR-0001: a
// test is admitted when it catches a failure class that already occurred —
// this class is "marketing register widening a guarantee past its mechanism."
test("claims the audit proved false stay dead", () => {
  const pages = [
    join(root, "README.md"),
    ...readdirSync(join(root, "site", "src", "pages")).map((f) =>
      join(root, "site", "src", "pages", f),
    ),
  ];
  const dead = [
    [/leaves? no trace/i, "uninstall leaves your data, on purpose — say what stays"],
    [/clos(es|ing) the indirect prompt-injection/i, "it raises the cost; advisory, not enforcement"],
    [/anything that would send your (private )?files/i, "scope to the shapes the regexes cover"],
    [/every guard has an off[- ]switch, every write has an undo\b(?![\s\S]{0,80}KEEL_)/i, "only true while each switch exists — cite them"],
  ];
  for (const file of pages) {
    const text = readFileSync(file, "utf8");
    for (const [re, why] of dead) {
      assert.ok(
        !re.test(text),
        `${file.slice(root.length + 1)} resurrects a disproven claim (${re}): ${why}`,
      );
    }
  }
});

// #33 moved both environment-dump rules into bash.redirect: the README had
// described one as a block and the other as an ask, both now false.
test("the README describes environment dumps as redirected, by the section that does it", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  assert.doesNotMatch(readme, /environment dump is blocked/i);
  assert.doesNotMatch(readme, /same words ask instead/i);
  assert.match(readme, /environment dump is redirected/i);
  assert.match(readme, /`bash\.redirect`/);
});

// #37: a confirm in a chain is redirected to run alone. The docs name the
// opt-out flag, so the name they give must be the one the shipped policy uses.
test("the docs name the chain-split opt-out the shipped policy carries", () => {
  const policy = readFileSync(join(root, "plugins", "keel", "policy", "security.json"), "utf8");
  assert.match(policy, /"noChainSplit": true/);
  for (const file of ["README.md", join("site", "src", "pages", "technical.astro")]) {
    const text = readFileSync(join(root, file), "utf8");
    assert.match(text, /noChainSplit/, file);
    assert.match(text, /run alone|gated one alone/, file);
  }
});

// #34 moved four confirms into bash.redirect. The README and both plain
// mentions on the philosophy page said the guard asks before uploading a
// credential file / sending private files; for these shapes it now steers.
test("the docs describe the HTTP upload, compose and git config rules as redirects", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  assert.doesNotMatch(readme, /asks before[^.]*uploading a\s+credential file over HTTP/i);
  assert.match(readme, /Four more shell-command rules redirect/);
  const philosophy = readFileSync(join(root, "site", "src", "pages", "philosophy.astro"), "utf8");
  assert.doesNotMatch(philosophy, /asks? before\s+(?:the\s+)?common ways of sending private files/i);
  const technical = readFileSync(join(root, "site", "src", "pages", "technical.astro"), "utf8");
  assert.match(technical, /git config --get &lt;key&gt;/);
});

// #35 made piping a fetched script into an interpreter a redirect. The README
// listed it among the asks. ADR-0006: this redirect moves the check to the
// agent rather than keeping it, so the docs must not say it keeps the same
// protection, and must say what is left unguarded.
test("the fetched-script redirect is described with its trade-off, not as an ask", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  const page = readFileSync(join(pagesDir, "technical.astro"), "utf8");
  assert.doesNotMatch(readme, /asks before[^.]*piping a remote script/i);
  for (const [file, text] of [["README.md", readme], ["technical.astro", page]]) {
    assert.match(text, /download it to a file, read it, then run the file/i, file);
    assert.match(text, /nothing guards running\s+the\s+downloaded file/i, file);
  }
});

// #40: an unattended run turns every ask into a skip-and-report block. The
// docs must name the switch the hook reads, the log verdict to look for, and
// scope the "list it in the final report" part as instruction text: the block
// is enforced, the report is not.
test("the docs describe unattended runs by the switch and verdict the hook uses", () => {
  const hook = readFileSync(join(root, "plugins", "keel", "hooks", "security-guard.mjs"), "utf8");
  assert.match(hook, /KEEL_GUARD_UNATTENDED === "1"/);
  assert.match(hook, /record\("unattended"/);
  for (const file of ["README.md", join("site", "src", "pages", "technical.astro")]) {
    const text = readFileSync(join(root, file), "utf8");
    assert.match(text, /KEEL_GUARD_UNATTENDED=1/, file);
    assert.match(text, /"verdict":"unattended"/, file);
    assert.match(text, /final report[^.]*;[^.]*instruction text/, file);
  }
});

// The re-audit found "v0.4" alive on the site while everything else said 0.5 —
// the version test checked the README and manifests but not the pages. Same
// disease, wider net, again.
test("no site page carries a stale version token", () => {
  const plugin = JSON.parse(
    readFileSync(join(root, "plugins", "keel", ".claude-plugin", "plugin.json"), "utf8"),
  );
  const [major, minor] = plugin.version.split(".");
  const want = `v${major}.${minor}`;
  const pagesDir = join(root, "site", "src", "pages");
  for (const f of readdirSync(pagesDir)) {
    const text = readFileSync(join(pagesDir, f), "utf8");
    for (const [tok] of text.matchAll(/\bv\d+\.\d+\b/g)) {
      assert.equal(tok, want, `site/src/pages/${f} says ${tok}; the plugin is ${want}`);
    }
  }
});

// PR #19 added the seventh skill and had to change "six" to "seven" in four
// places by hand; the review caught that nothing would notice the eighth. A
// count of a directory is a derivable fact (ADR-0002), so where prose states
// one, this checks it against the directory. Same for the two hand-kept lists
// on the site that mirror code: the CLI line and the off-switch table.
const skillDirs = readdirSync(join(root, "plugins", "keel", "skills")).filter((d) =>
  existsSync(join(root, "plugins", "keel", "skills", d, "SKILL.md")),
);
const pagesDir = join(root, "site", "src", "pages");
const pages = [
  join(root, "README.md"),
  ...readdirSync(pagesDir).map((f) => join(pagesDir, f)),
];

test("every count of skills or ADRs in the README and on the site matches the directory", () => {
  const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight",
    "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen"];
  const adrs = readdirSync(join(root, "docs", "adr")).filter((f) => /^\d{4}-.*\.md$/.test(f));
  // "two short ADRs" outlived ADR-0003 on the technical page the same way.
  const counted = [
    [/^(?:skills|ways to ask)$/i, skillDirs.length, "plugins/keel/skills"],
    [/ADRs$/i, adrs.length, "docs/adr"],
  ];
  const count = new RegExp(`\\b(${words.join("|")}|\\d+) ((?:[a-z]+ )?ADRs|skills|ways to ask)\\b`, "gi");
  let skillCounts = 0;
  for (const file of pages) {
    for (const [phrase, n, noun] of readFileSync(file, "utf8").matchAll(count)) {
      const [, want, dir] = counted.find(([re]) => re.test(noun));
      if (dir === "plugins/keel/skills") skillCounts++;
      const said = /\d/.test(n) ? Number(n) : words.indexOf(n.toLowerCase());
      assert.equal(said, want, `${file.slice(root.length + 1)} says "${phrase}"; ${dir} has ${want}`);
    }
  }
  assert.ok(skillCounts > 0, "no skill count found — if the prose dropped them, drop that row");
});

test("the skills page has a section for every skill keel ships", () => {
  const page = readFileSync(join(pagesDir, "skills.astro"), "utf8");
  const headed = new Set([...page.matchAll(/<h3[^>]*>([a-z-]+):/g)].map((m) => m[1]));
  assert.deepEqual([...headed].sort(), [...skillDirs].sort(), "skills.astro headings vs plugins/keel/skills");
});

test("the technical page lists exactly the commands bin/keel dispatches", () => {
  const page = readFileSync(join(pagesDir, "technical.astro"), "utf8");
  const [, line] = page.match(/id="cli"[\s\S]*?<code>keel ([a-z ·\n-]+)<\/code>/) ?? [];
  assert.ok(line, "technical.astro lost its CLI line");
  const listed = line.split("·").map((s) => s.trim()).filter(Boolean);
  const dispatched = [...commands].filter((c) => c !== "help");
  assert.deepEqual(listed.sort(), dispatched.sort(), "technical.astro CLI line vs bin/keel dispatch");
});

// The plain pages carry the same list in the same shape; review of #9 found
// skills.astro a command behind while technical.astro was pinned. Every
// `<code>keel a · b · …</code>` on any page is checked, so a copy can't hide.
test("every page that lists keel's commands lists exactly the dispatched ones", () => {
  const dispatched = [...commands].filter((c) => c !== "help").sort();
  let lists = 0;
  for (const f of readdirSync(pagesDir).filter((f) => f.endsWith(".astro"))) {
    for (const [, line] of readFileSync(join(pagesDir, f), "utf8").matchAll(/<code>keel ([a-z ·\n-]+)<\/code>/g)) {
      if (!line.includes("·")) continue;
      lists++;
      const listed = line.split("·").map((s) => s.trim()).filter(Boolean).sort();
      assert.deepEqual(listed, dispatched, `${f} command list vs bin/keel dispatch`);
    }
  }
  assert.ok(lists >= 2, `expected the technical and skills pages' lists, found ${lists}`);
});

test("the install page's off-switch table has every *_OFF key the code reads", () => {
  const sources = [
    join(root, "plugins", "keel", "bin", "keel"),
    ...readdirSync(join(root, "plugins", "keel", "hooks"))
      .filter((f) => f.endsWith(".mjs"))
      .map((f) => join(root, "plugins", "keel", "hooks", f)),
  ];
  const inCode = new Set(
    sources.flatMap((f) => [...readFileSync(f, "utf8").matchAll(/\bKEEL_[A-Z_]+_OFF\b/g)].map((m) => m[0])),
  );
  const table = new Set(
    [...readFileSync(join(pagesDir, "install.astro"), "utf8").matchAll(/<td>(KEEL_[A-Z_]+_OFF)=1<\/td>/g)].map((m) => m[1]),
  );
  assert.ok(inCode.size > 0, "found no *_OFF keys in the code");
  assert.deepEqual([...table].sort(), [...inCode].sort(), "install.astro off-switch table vs the code");
});

// #36 shipped a redirect no rule had before: rm -r/-f on a variable path.
// The README and the technical page name it and its rewrite.
test("the variable-path rm redirect is listed with its rewrite", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  const page = readFileSync(join(pagesDir, "technical.astro"), "utf8");
  assert.match(readme, /path built from a variable is\s+redirected/);
  assert.match(readme, /`"\$\{VAR:\?\}"`/);
  assert.match(page, /"\$&#123;VAR:\?&#125;"/);
});
