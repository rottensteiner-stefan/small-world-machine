#!/usr/bin/env node
/**
 * Character gate runner (`npm run check:characters`).
 *
 * Profile-driven: each character ships `character.profile.json` next to its GLB in its own asset repo.
 * Discovery: every `public/assets/kits/characters/<id>/character.glb` (local, git-ignored symlinks) is resolved
 * to its real directory; a sibling `character.profile.json` there is audited. Characters without a profile are listed
 * and skipped. Explicit profile paths may be passed instead.
 *
 * Usage:
 *   npm run check:characters
 *   npm run check:characters -- <path/to/character.profile.json> [--model wip.glb] [--json out.json]
 *
 * Gates: see `.agents/scripts/character-pipeline/audit_characters.py` and `docs/guides/character-pipeline.md`.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const auditScript = path.join(here, "character-pipeline/audit_characters.py");
const kitDir = path.join(repoRoot, "public/assets/kits/characters");

function findBlender() {
  const candidates = [process.env.BLENDER_PATH, "/Applications/Blender.app/Contents/MacOS/Blender", "/usr/local/bin/blender", "/usr/bin/blender"];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  const which = spawnSync("which", ["blender"], { encoding: "utf-8" });
  return which.status === 0 && which.stdout.trim() ? which.stdout.trim() : null;
}

function discoverProfiles() {
  if (!fs.existsSync(kitDir)) return [];
  const profiles = [];
  for (const id of fs.readdirSync(kitDir).sort()) {
    const glb = path.join(kitDir, id, "character.glb");
    if (!fs.existsSync(glb)) continue;
    const profile = path.join(path.dirname(fs.realpathSync(glb)), "character.profile.json");
    if (fs.existsSync(profile)) profiles.push(profile);
    else console.log(`-- ${id}: no character.profile.json next to the model, skipped`);
  }
  return profiles;
}

const blender = findBlender();
if (!blender) {
  console.error("Blender not found. Set BLENDER_PATH or install Blender.");
  process.exit(1);
}

const args = process.argv.slice(2);
const explicit = args.some((a) => a.endsWith(".profile.json"));
const auditArgs = explicit ? args : [...discoverProfiles(), ...args];
if (!auditArgs.some((a) => a.endsWith(".profile.json"))) {
  console.error("No character profiles found.");
  process.exit(1);
}

const res = spawnSync(blender, ["--factory-startup", "-b", "-P", auditScript, "--", ...auditArgs], { stdio: "inherit" });
process.exit(res.status ?? 1);
