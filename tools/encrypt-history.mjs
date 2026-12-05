// Encrypts pulse_history.json into vault.dat for the app (AES-256-GCM, key from
// PBKDF2-SHA256 with 600,000 iterations). The password is read from PULSE_PASSWORD
// and never written anywhere.
//   PULSE_PASSWORD='...' node tools/encrypt-history.mjs <pulse_history.json> <vault.dat>
import { readFileSync, writeFileSync } from "node:fs";
import { webcrypto as crypto } from "node:crypto";

const [src, out] = process.argv.slice(2);
const pw = process.env.PULSE_PASSWORD && process.env.PULSE_PASSWORD.trim().toLowerCase(); // app.js unlockVault normalises the same way
if (!src || !out || !pw) {
  console.error("usage: PULSE_PASSWORD=... node encrypt-history.mjs <in.json> <out.dat>");
  process.exit(2);
}
const plain = readFileSync(src);
const bundle = JSON.parse(plain);
const ITER = 600000;
const salt = crypto.getRandomValues(new Uint8Array(16));
const iv = crypto.getRandomValues(new Uint8Array(12));
const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveKey"]);
const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: ITER, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
const b64 = (u) => Buffer.from(u).toString("base64");
writeFileSync(out, JSON.stringify({ kind: "pulse-vault", v: 1, generated: bundle.generated, iter: ITER, salt: b64(salt), iv: b64(iv), ct: b64(ct) }));
console.log(`${out}: ${(ct.length / 1024).toFixed(0)} KB encrypted, ${bundle.days.length} days`);
