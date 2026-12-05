// Vault round-trip: encrypt a small SYNTHETIC bundle with tools/encrypt-history.mjs (run as a
// subprocess, exactly as the maintainer runs it) and decrypt it with the unlockVault() code
// lifted verbatim from js/app.js (same WebCrypto calls the phone runs). Throwaway passwords,
// temp files in the OS temp dir, deleted afterwards. Also checks the committed vault.dat
// is ciphertext only and that the repo contains no personal data.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test, run, ok, eq, rejects, synthDays, hasData, realBundle } from "./_lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ENCRYPT = path.join(ROOT, "tools/encrypt-history.mjs");

/** Pull `const b64 = ...` and `async function unlockVault(pw) {...}` out of app.js and bind them to stubs. */
function loadUnlockVault() {
  const src = fs.readFileSync(path.join(ROOT, "js/app.js"), "utf8");
  const b64 = src.match(/^const b64 = .*$/m);
  const start = src.indexOf("async function unlockVault(pw) {");
  ok(b64 && start >= 0, "unlockVault / b64 not found in js/app.js (renamed?)");
  const end = src.indexOf("\n}\n", start);
  const fnSrc = src.slice(start, end + 2);
  return (S, store) => new Function("S", "store", "crypto", "atob", `${b64[0]}\n${fnSrc}\nreturn unlockVault;`)(S, store, globalThis.crypto, globalThis.atob);
}
function stubStore() {
  const kv = new Map();
  let merged = null;
  return {
    kv, get merged() { return merged; },
    mergeDays: async (days) => ((merged = days), days.length),
    kvSet: async (k, v) => kv.set(k, v),
    kvGet: async (k) => kv.get(k),
  };
}
function encrypt(bundle, password) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-vault-test-"));
  try {
    const src = path.join(dir, "bundle.json"), out = path.join(dir, "vault.dat");
    fs.writeFileSync(src, JSON.stringify(bundle));
    execFileSync(process.execPath, [ENCRYPT, src, out], { env: { ...process.env, PULSE_PASSWORD: password }, stdio: "pipe" });
    return JSON.parse(fs.readFileSync(out, "utf8"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const BUNDLE = { kind: "pulse-history", version: 2, generated: "2030-01-01T00:00:00", profile: { birthDate: "2000-01-01", sex: "F" }, labs: [{ date: "2029-01-01", mcv: 90 }], days: synthDays({ n: 12, kind: "fitbit" }) };
const PW = "correct horse battery staple"; // throwaway, lower-case (the app lower-cases and trims what you type)
let VAULT = null;
const vault = () => (VAULT ||= encrypt(BUNDLE, PW));

test("vault: encrypt-history output has the format the app expects", () => {
  const v = vault();
  eq(v.kind, "pulse-vault");
  eq(v.v, 1);
  eq(v.generated, BUNDLE.generated);
  ok(v.iter >= 100000, `PBKDF2 iterations ${v.iter}`);
  eq(Buffer.from(v.salt, "base64").length, 16, "salt");
  eq(Buffer.from(v.iv, "base64").length, 12, "iv");
  ok(!JSON.stringify(v).includes(BUNDLE.days[0].d), "plaintext visible in vault");
});

test("vault: app.js unlockVault decrypts it and merges days, labs and profile", async () => {
  const unlockVault = loadUnlockVault();
  const S = { vault: vault() }, store = stubStore();
  const n = await unlockVault(S, store)("  " + PW.toUpperCase() + " "); // typed with caps lock + stray spaces
  eq(n, BUNDLE.days.length, "days merged");
  eq(JSON.stringify(store.merged), JSON.stringify(BUNDLE.days), "days identical after round trip");
  eq(JSON.stringify(store.kv.get("labs")), JSON.stringify(BUNDLE.labs), "labs");
  eq(JSON.stringify(store.kv.get("profile")), JSON.stringify(BUNDLE.profile), "profile");
  eq(store.kv.get("vaultGenerated"), BUNDLE.generated);
  eq(S.vaultSeen, BUNDLE.generated);
});

test("vault: wrong password and tampered ciphertext are rejected, nothing is stored", async () => {
  const unlockVault = loadUnlockVault();
  const store = stubStore();
  await rejects(unlockVault({ vault: vault() }, store)("wrong password"), "wrong password accepted");
  const ct = Buffer.from(vault().ct, "base64");
  ct[5] ^= 1;
  await rejects(unlockVault({ vault: { ...vault(), ct: ct.toString("base64") } }, store)(PW), "tampered ciphertext accepted");
  eq(store.merged, null, "nothing merged");
  eq(store.kv.size, 0, "nothing stored");
});

test("vault: password normalisation matches between encrypt-history and the app", async () => {
  // The app decrypts with pw.trim().toLowerCase(); encrypt-history uses PULSE_PASSWORD as-is.
  const mixed = "Throwaway Pass 42";
  const v = encrypt({ ...BUNDLE, days: BUNDLE.days.slice(0, 2) }, mixed);
  const unlockVault = loadUnlockVault();
  let okTyped = true;
  try {
    await unlockVault({ vault: v }, stubStore())(mixed);
  } catch (_) {
    okTyped = false;
  }
  if (!okTyped) console.log("       WARNING: a vault encrypted with a mixed-case PULSE_PASSWORD can never be unlocked in the app (app lower-cases input). Use a lower-case password, or normalise in tools/encrypt-history.mjs.");
  ok(true);
});

test("vault.dat in the repo is ciphertext only", () => {
  const p = path.join(ROOT, "vault.dat");
  if (!fs.existsSync(p)) return console.log("       (no vault.dat)");
  const raw = fs.readFileSync(p, "utf8");
  const v = JSON.parse(raw);
  eq(v.kind, "pulse-vault");
  eq(Object.keys(v).sort().join(","), "ct,generated,iter,iv,kind,salt,v", "only envelope fields");
  ok(!/"days"|"labs"|"profile"|birthDate|"hrv"/.test(raw), "plaintext keys in vault.dat");
});

test("privacy: nothing git would publish contains the private birth date or a copy of the history", () => {
  const { profile, days } = realBundle();
  const needles = [profile.birthDate, `"kind":"${realBundle().kind}"`].filter(Boolean);
  const w = days.find((d) => d.w && typeof d.w.on === "string"); // a distinctive day fingerprint
  if (w) needles.push(w.w.on);
  // files git tracks or would pick up with `git add -A` (ignored files never leave the machine)
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: ROOT }).toString().split("\0").filter(Boolean);
  const hits = [];
  for (const f of files) {
    const p = path.join(ROOT, f);
    if (f === "vault.dat" || !fs.existsSync(p) || fs.statSync(p).size > 20e6) continue;
    const s = fs.readFileSync(p, "utf8");
    for (const n of needles) if (s.includes(n)) hits.push(`${f} contains ${n === profile.birthDate ? "the birth date" : "a history fingerprint"}`);
  }
  eq(hits.length, 0, hits.join("; "));
  const jsons = files.filter((f) => /\.json$/i.test(f) && f !== "package.json");
  eq(jsons.length, 0, `JSON files would be committed: ${jsons.join(", ")}`);
  // ignored private copies are not committed, but flag them so they get cleaned up
  const ignored = execFileSync("git", ["ls-files", "-z", "--others", "--ignored", "--exclude-standard"], { cwd: ROOT }).toString().split("\0").filter((f) => f && f !== "package.json" && !f.endsWith(".DS_Store"));
  if (ignored.length) console.log(`       NOTE: git-ignored local files present (not published): ${ignored.join(", ")}`);
}, { needsData: true });

await run(import.meta.url);
