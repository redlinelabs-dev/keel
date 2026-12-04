/**
 * `keel setup`'s GitHub-owners step (#39), driven through the CLI with a
 * stubbed `gh`. Run: node --test
 *
 * The guard lets `gh pr create` through to repos whose owner is listed under
 * `github.owners` in the policy overlay (#38). Setup fills that list from `gh`
 * so the owner never keeps it by hand. What these pin:
 *
 *   - a signed-in gh plus consent writes the owners, backs the overlay up
 *     first, and leaves the rest of the overlay alone
 *   - no consent writes nothing
 *   - a missing or signed-out gh skips the step with the by-hand recipe, and
 *     setup still exits 0
 *   - a re-run shows the existing list and adds only what is new
 *
 * The real gh is never run: hermetic.mjs shadows it with one that exits 127,
 * and the signed-in cases put their own fake ahead of that.
 */

import "./hermetic.mjs";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, chmodSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const KEEL = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "keel");

const SIGNED_IN = `#!/bin/sh
case "$*" in
  "auth status"*) exit 0 ;;
  "api user --jq .login") echo JimmayVV ;;
  "api user/orgs --paginate --jq .[].login") printf 'redlinelabs-dev\\nacme-co\\n' ;;
  *) echo "unexpected gh call: $*" >&2; exit 9 ;;
esac
`;

const SIGNED_OUT = `#!/bin/sh
case "$*" in
  "auth status"*) echo "You are not logged into any GitHub hosts." >&2; exit 1 ;;
  *) echo "unexpected gh call: $*" >&2; exit 9 ;;
esac
`;

function world({ gh, overlay } = {}) {
  const root = mkdtempSync(join(tmpdir(), "keel-setup-gh-"));
  const cfg = join(root, "cfg");
  const xdg = join(root, "xdg");
  const bin = join(root, "bin");
  mkdirSync(cfg);
  mkdirSync(join(xdg, "keel"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(cfg, "settings.json"), JSON.stringify({ env: { KEEL_DEVICE: "testbox" } }));
  if (gh) {
    writeFileSync(join(bin, "gh"), gh);
    chmodSync(join(bin, "gh"), 0o755);
  }
  const file = join(xdg, "keel", "policy.json");
  if (overlay !== undefined) writeFileSync(file, typeof overlay === "string" ? overlay : JSON.stringify(overlay, null, 2));
  return { root, cfg, xdg, bin, file };
}

const setup = (w, ...args) =>
  spawnSync(process.execPath, [KEEL, "setup", "--non-interactive", "--skip", "memory,reflect", ...args], {
    encoding: "utf-8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: w.cfg, XDG_CONFIG_HOME: w.xdg, PATH: `${w.bin}:${process.env.PATH}` },
  });

const read = (w) => JSON.parse(readFileSync(w.file, "utf-8"));
const done = (w) => rmSync(w.root, { recursive: true, force: true });
const backups = (w) => readdirSync(dirname(w.file)).filter((n) => n.startsWith("policy.json.keel-backup"));

describe("keel setup: GitHub owners, gh signed in", () => {
  // The same writer as doctor's clean-up (#32 review): a dated backup, a temp
  // file renamed over the overlay, and the undo printed.
  test("consent writes the owners, backs up the overlay, keeps the rest, prints the undo", () => {
    const before = { bash: { allow: [{ pattern: "^make test$", reason: "mine" }] } };
    const w = world({ gh: SIGNED_IN, overlay: before });
    const r = setup(w, "--github-owners", "yes");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const after = read(w);
    assert.deepEqual(after.github.owners, ["JimmayVV", "redlinelabs-dev", "acme-co"]);
    assert.deepEqual(after.bash, before.bash, "other overlay content must survive");
    const b = backups(w);
    assert.equal(b.length, 1, r.stdout);
    assert.match(b[0], /^policy\.json\.keel-backup-\d{8}-\d{6}$/);
    const backup = join(dirname(w.file), b[0]);
    assert.deepEqual(JSON.parse(readFileSync(backup, "utf-8")), before, "backup holds the pre-run overlay");
    const undo = r.stdout.split("\n").find((l) => /undo:/.test(l));
    assert.ok(undo?.includes(`cp '${backup}' '${w.file}'`), r.stdout);
    assert.deepEqual(readdirSync(dirname(w.file)).filter((n) => n.includes("keel-tmp")), [], "no temp file left");
    done(w);
  });

  test("consent with no overlay yet creates one holding only the owners, and prints the undo", () => {
    const w = world({ gh: SIGNED_IN });
    const r = setup(w, "--github-owners", "yes");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(read(w), { github: { owners: ["JimmayVV", "redlinelabs-dev", "acme-co"] } });
    assert.deepEqual(backups(w), [], "nothing to back up");
    const undo = r.stdout.split("\n").find((l) => /undo:/.test(l));
    assert.ok(undo?.includes(`rm '${w.file}'`), r.stdout);
    done(w);
  });

  test("y and a bare flag count as consent, as in doctor", () => {
    for (const args of [["--github-owners", "y"], ["--github-owners"]]) {
      const w = world({ gh: SIGNED_IN });
      const r = setup(w, ...args);
      assert.deepEqual(read(w).github.owners, ["JimmayVV", "redlinelabs-dev", "acme-co"], `${args.join(" ")}\n${r.stdout}`);
      done(w);
    }
  });

  test("without consent the list is shown and nothing is written", () => {
    const w = world({ gh: SIGNED_IN });
    const r = setup(w);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /JimmayVV/);
    assert.match(r.stdout, /redlinelabs-dev/);
    assert.match(r.stdout, /--github-owners yes/, "says how to accept");
    assert.equal(existsSync(w.file), false, "nothing written without consent");
    done(w);
  });

  test("declining writes nothing", () => {
    const overlay = { bash: { blocked: [] } };
    const w = world({ gh: SIGNED_IN, overlay });
    const r = setup(w, "--github-owners", "no");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(read(w), overlay);
    assert.deepEqual(backups(w), [], "no write, so no backup");
    done(w);
  });

  test("a re-run shows the existing list and adds only what is new", () => {
    const w = world({ gh: SIGNED_IN, overlay: { github: { owners: ["jimmayvv", "old-org"] } } });
    const r = setup(w, "--github-owners", "yes");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /old-org/, "the existing list is shown");
    assert.deepEqual(read(w).github.owners, ["jimmayvv", "old-org", "redlinelabs-dev", "acme-co"],
      "case-insensitive: JimmayVV is already listed; nothing is removed");

    const again = setup(w, "--github-owners", "yes");
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.match(again.stdout, /already listed/);
    assert.deepEqual(read(w).github.owners, ["jimmayvv", "old-org", "redlinelabs-dev", "acme-co"]);
    done(w);
  });

  test("an overlay that is not valid JSON is left alone, and setup still finishes", () => {
    const w = world({ gh: SIGNED_IN, overlay: "{ not json" });
    const r = setup(w, "--github-owners", "yes");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(readFileSync(w.file, "utf-8"), "{ not json");
    assert.match(r.stdout, /not valid JSON/);
    done(w);
  });

  test("--skip github skips the step", () => {
    const w = world({ gh: SIGNED_IN });
    const r = spawnSync(process.execPath, [KEEL, "setup", "--non-interactive", "--skip", "memory,reflect,github", "--github-owners", "yes"], {
      encoding: "utf-8",
      env: { ...process.env, CLAUDE_CONFIG_DIR: w.cfg, XDG_CONFIG_HOME: w.xdg, PATH: `${w.bin}:${process.env.PATH}` },
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(existsSync(w.file), false);
    done(w);
  });
});

describe("keel setup: GitHub owners, no usable gh", () => {
  test("gh missing: skipped with the by-hand recipe, setup succeeds", () => {
    const w = world();
    const r = setup(w, "--github-owners", "yes");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /gh not found/);
    assert.match(r.stdout, /"github":\s*\{\s*"owners"/, "shows the overlay shape to add by hand");
    assert.equal(existsSync(w.file), false);
    done(w);
  });

  test("gh signed out: skipped with the by-hand recipe, setup succeeds", () => {
    const w = world({ gh: SIGNED_OUT });
    const r = setup(w, "--github-owners", "yes");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /not signed in/);
    assert.match(r.stdout, /gh auth login/);
    assert.match(r.stdout, /"github":\s*\{\s*"owners"/);
    assert.equal(existsSync(w.file), false);
    done(w);
  });
});
