// Biological-age estimators: PhenoAge (Levine 2018) and the wearable age.
import { phenoFromInputs, phenoAge, wearableAge } from "../../js/bioage.js";
import { test, run, ok, eq, close, noBadNumbers, pipeline, realBundle, realDays, edgeCases, synthDays } from "./_lib.mjs";

const REF = { albumin: 47, creatinine: 80, glucose: 4.8, lnCrp: Math.log(0.05), lymphPct: 35, mcv: 89, rdw: 12.5, alp: 70, wbc: 6.0 };

test("PhenoAge unit test (BioAge R package reference): -> 13.96", () => {
  close(phenoFromInputs(REF, 24), 13.96, 0.01, "PhenoAge");
});

test("PhenoAge moves the right way: older, higher CRP, higher RDW, lower albumin -> older", () => {
  const base = phenoFromInputs(REF, 24);
  ok(phenoFromInputs(REF, 34) > base + 5, "chronological age");
  ok(phenoFromInputs({ ...REF, lnCrp: Math.log(1) }, 24) > base, "CRP");
  ok(phenoFromInputs({ ...REF, rdw: 14.5 }, 24) > base, "RDW");
  ok(phenoFromInputs({ ...REF, albumin: 40 }, 24) > base, "albumin");
});

test("phenoAge(lab) converts report units (CRP mg/L, creatinine/glucose mg/dL) to the same answer", () => {
  const lab = { date: "2025-01-01", albumin_gl: 47, creatinine_mgdl: 80 / 88.42, glucose_mgdl: 4.8 * 18.016, crp_mgl: 0.5, lymphPct: 35, mcv: 89, rdw: 12.5, alp: 70, wbc: 6.0 };
  const r = phenoAge(lab, 24, [lab]);
  close(r.age, 13.96, 0.01, "converted");
  eq(r.imputed.length, 0, "nothing imputed");
  eq(r.contrib.length, 9, "9 contributions");
  noBadNumbers(r, "phenoAge result");
  // CRP below the assay floor is clamped to 0.05 mg/L, never log(0)
  const low = phenoAge({ ...lab, crp_mgl: 0 }, 24, [lab]);
  ok(Number.isFinite(low.age), "CRP 0 handled");
});

test("phenoAge imputes up to 3 missing markers from the nearest lab, else returns null", () => {
  const full = { date: "2025-01-01", albumin_gl: 47, creatinine_umol: 80, glucose_mmol: 4.8, crp_mgl: 0.5, lymphPct: 35, mcv: 89, rdw: 12.5, alp: 70, wbc: 6.0 };
  const partial = { date: "2025-06-01", lymphPct: 33, mcv: 88, rdw: 12.6, alp: 72, wbc: 5.8, albumin_gl: 46 };
  const r = phenoAge(partial, 24, [full, partial]);
  ok(r && r.imputed.length === 3, `imputed ${r && r.imputed}`);
  eq(phenoAge({ date: "2025-06-01", mcv: 88 }, 24, [full]), null, "too many missing");
  eq(phenoAge({ date: "2025-06-01", mcv: 88 }, 24, []), null, "nothing to borrow");
});

test("real labs: every PhenoAge is finite and within a plausible range", () => {
  const { labs, profile } = realBundle();
  let n = 0;
  for (const l of labs) {
    const age = (Date.parse(l.date) - Date.parse(profile.birthDate)) / (365.2425 * 864e5);
    const r = phenoAge(l, age, labs);
    if (!r) continue;
    n++;
    noBadNumbers(r, `lab ${l.date}`);
    ok(r.age > -10 && r.age < age + 20, `PhenoAge ${r.age.toFixed(1)} at age ${age.toFixed(1)}`);
  }
  ok(n >= 1, "at least one lab scored");
}, { needsData: true });

test("wearableAge on real data: finite, components explained, within ±15 y of real age", () => {
  const { H } = pipeline(realDays());
  const w = wearableAge(H, realBundle().profile);
  ok(w, "result");
  noBadNumbers(w, "wearableAge");
  ok(Math.abs(w.age - w.chrono) <= 15, `wearable age ${w.age} vs ${w.chrono}`);
  ok(w.components.every((c) => c.name && c.value && Math.abs(c.years) <= 5), "components capped at ±5 y");
}, { needsData: true });

test("wearableAge edge cases: no throw, null when < 2 components, never NaN", () => {
  const profile = { birthDate: "2000-01-01", sex: "M" };
  for (const [name, days] of Object.entries(edgeCases())) {
    const { H } = pipeline(days);
    const w = wearableAge(H, profile);
    if (w) noBadNumbers(w, `wearableAge ${name}`);
  }
  eq(wearableAge([], profile), null, "empty");
  const f = wearableAge(pipeline(synthDays({ n: 60, kind: "whoop" })).H, { birthDate: "1990-01-01", sex: "F" });
  ok(f && f.components.length >= 3, "female profile works");
});

await run(import.meta.url);
