// Biological age estimators.
import { isNum, median, round, sleepRegularityIndex } from "./engine.js";

// ------------------------------------------------------------------ PhenoAge (blood)
// Levine et al. 2018, Aging 10(4):573. Coefficients as implemented in the BioAge R package
// (dayoonkwon/BioAge, R/phenoage_calc.R). Unit test: age 24, alb 47, creat 80, glu 4.8,
// CRP 0.05 mg/dL, lymph 35, MCV 89, RDW 12.5, ALP 70, WBC 6.0 -> 13.96.
const PHENO = {
  albumin: { coef: -0.03359355, unit: "g/L", ref: 45 },
  creatinine: { coef: 0.009506491, unit: "µmol/L", ref: 80 },
  glucose: { coef: 0.1953192, unit: "mmol/L", ref: 5.0 },
  lnCrp: { coef: 0.09536762, unit: "", ref: Math.log(0.1) },
  lymphPct: { coef: -0.01199984, unit: "%", ref: 30 },
  mcv: { coef: 0.02676401, unit: "fL", ref: 90 },
  rdw: { coef: 0.3306156, unit: "%", ref: 13 },
  alp: { coef: 0.001868778, unit: "U/L", ref: 70 },
  wbc: { coef: 0.05542406, unit: "10³/µL", ref: 6.5 },
};
const NAMES = { albumin: "Albumin", creatinine: "Creatinine", glucose: "Glucose", lnCrp: "CRP", lymphPct: "Lymphocytes", mcv: "MCV (red cell size)", rdw: "RDW", alp: "Alkaline phosphatase", wbc: "White cells" };

export function phenoFromInputs(x, age) {
  let xb = -19.90667 + 0.08035356 * age;
  for (const [k, p] of Object.entries(PHENO)) xb += p.coef * x[k];
  const M = 1 - Math.exp((-1.51714 * Math.exp(xb)) / 0.007692696);
  return 141.50225 + Math.log(-0.0055305 * Math.log(1 - M)) / 0.090165;
}

/** Convert one lab entry (units as printed on the Luxembourg/French reports) into PhenoAge inputs. */
function inputs(l) {
  return {
    albumin: l.albumin_gl,
    creatinine: isNum(l.creatinine_mgdl) ? l.creatinine_mgdl * 88.42 : l.creatinine_umol,
    glucose: isNum(l.glucose_mgdl) ? l.glucose_mgdl / 18.016 : l.glucose_mmol,
    lnCrp: isNum(l.crp_mgl) ? Math.log(Math.max(l.crp_mgl, 0.05) / 10) : undefined, // mg/L -> mg/dL
    lymphPct: l.lymphPct, mcv: l.mcv, rdw: l.rdw, alp: l.alp, wbc: l.wbc,
  };
}

/**
 * PhenoAge for one lab. Missing markers are borrowed from the nearest other lab (listed in
 * `imputed`); returns null if more than 3 are missing.
 */
export function phenoAge(lab, age, allLabs = []) {
  const x = inputs(lab);
  const imputed = [];
  for (const k of Object.keys(PHENO)) {
    if (isNum(x[k])) continue;
    const others = allLabs
      .filter((o) => o !== lab && isNum(inputs(o)[k]))
      .sort((a, b) => Math.abs(Date.parse(a.date) - Date.parse(lab.date)) - Math.abs(Date.parse(b.date) - Date.parse(lab.date)));
    if (!others.length) return null;
    x[k] = inputs(others[0])[k];
    imputed.push(NAMES[k].split(" ")[0]);
  }
  if (imputed.length > 3) return null;
  const pa = phenoFromInputs(x, age);
  // years each marker adds/removes vs a typical healthy-adult value (dAge/dxb = 1/0.090165)
  const contrib = Object.entries(PHENO)
    .map(([k, p]) => ({
      name: NAMES[k],
      value: k === "lnCrp" ? `${round(Math.exp(x[k]) * 10, 2)} mg/L` : `${round(x[k], 1)} ${p.unit}`,
      years: (p.coef * (x[k] - p.ref)) / 0.090165,
    }))
    .sort((a, b) => Math.abs(b.years) - Math.abs(a.years));
  const notes = ["PhenoAge was built on US adults aged 20-84; at 24 a healthy result typically lands around 10 years below real age, so watch the gap and its trend more than the number."];
  if (x.mcv < 82) notes.push("Your red cells are small (MCV ≈ 80, the same since 2011). PhenoAge rewards low MCV, which flatters your result by ~2-3 years.");
  // honesty flags: >1 borrowed marker = low confidence; the model was fitted on adults 20-84,
  // so a result under 18 (or a test taken before 20) is outside what it can say much about
  const lowConfidence = imputed.length > 1;
  const outOfRange = pa < 18 || age < 20;
  if (lowConfidence) notes.push(`${imputed.length} of 9 markers were borrowed from another test, so treat this one as a rough estimate.`);
  if (outOfRange) notes.push(age < 20 ? "This test was taken before 20, below the age range PhenoAge was built on." : "A result under 18 is below the range the model was built on; it means 'very young markers', not a precise age.");
  return { age: pa, imputed, contrib, lowConfidence, outOfRange, note: notes.join(" ") };
}

// ------------------------------------------------------------------ wearable age
// Built like WHOOP Age (2025 white paper): each metric's all-cause-mortality hazard ratio,
// relative to a healthy target, becomes years via the Gompertz slope (≈9%/year, the same
// 0.09 PhenoAge uses): years = ln(HR) / 0.09. Metrics overlap, so each counts at 60%.
const SLOPE = 0.09, SHRINK = 0.6, CAP = 5;
const yrs = (hr) => Math.max(-CAP, Math.min(CAP, (Math.log(hr) / SLOPE) * SHRINK));
const interp = (pts, x) => {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  }
  return pts[pts.length - 1][1];
};

// Paluch 2022 (Lancet Public Health), adults < 60, quartile medians -> HR; flat above 8,911.
const stepsLogHR = (s) => interp([[4849, 0], [7245, Math.log(0.59)], [8911, Math.log(0.51)]], s);
// Windred 2024 (SLEEP): SRI quintile medians -> HR.
const sriLogHR = (s) => interp([[65.1, 0], [75.6, Math.log(0.8)], [81.0, Math.log(0.75)], [85.2, Math.log(0.72)], [89.8, Math.log(0.7)]], s);
// HUNT3 healthy men / women: mean VO2max by age (ntnu.edu/cerg/fitness-numbers).
const HUNT_M = [[25, 54], [35, 49], [45, 47], [55, 42], [65, 39], [75, 34]];
const HUNT_F = [[25, 45], [35, 42], [45, 40], [55, 35], [65, 32], [75, 28]];
// WHOOP's VO2max targets for men by age (white paper), women ≈ 85%.
const vo2Target = (age, sex) => interp([[20, 46], [25, 46], [30, 44], [35, 42], [40, 40], [45, 37], [50, 36], [55, 34], [60, 32]], age) * (sex === "F" ? 0.85 : 1);

function fitnessAge(vo2, sex) {
  const t = sex === "F" ? HUNT_F : HUNT_M;
  if (vo2 >= t[0][1]) return 20;
  for (let i = 1; i < t.length; i++) if (vo2 >= t[i][1]) {
    const [a0, v0] = t[i - 1], [a1, v1] = t[i];
    return a0 + ((v0 - vo2) * (a1 - a0)) / (v0 - v1);
  }
  return 80;
}

/** Estimate from the last 90 days. */
export function wearableAge(H, profile) {
  const end = H.length ? H[H.length - 1].t : Date.now();
  const recent = H.filter((h) => end - h.t <= 90 * 864e5);
  const age = (end - Date.parse(profile.birthDate + "T12:00:00")) / (365.2425 * 864e5);
  const steps = median(recent.map((h) => h.steps).filter(isNum));
  // Resting HR and sleep are measured differently by each wearable (WHOOP vs Fitbit), so use
  // only the current device once it has 14+ nights in the window; otherwise pool.
  const lastDev = [...recent].reverse().find((h) => h.device !== "phone");
  const dev = lastDev ? lastDev.device : null;
  const devRows = dev ? recent.filter((h) => h.device === dev && isNum(h.rhr)) : [];
  const basis = devRows.length >= 14 ? recent.filter((h) => h.device === dev) : recent;
  const rhrVals = basis.map((h) => h.rhr).filter(isNum);
  const rhr = median(rhrVals);
  const sleepH = median(basis.map((h) => h.asleep).filter(isNum)) / 60;
  const devName = devRows.length >= 14 ? (dev === "whoop" ? "WHOOP" : dev === "fitbit" ? "Fitbit" : dev) : "all devices";
  const sri = sleepRegularityIndex(recent);
  const comps = [];
  if (isNum(rhr)) {
    // Uth 2004 non-exercise estimate VO2max ≈ 15.3·HRmax/HRrest. It was derived from *seated*
    // resting HR; sleeping RHR runs ~7 bpm lower, so add that back to avoid flattering you.
    const vo2 = (15.3 * (208 - 0.7 * age)) / (rhr + 7);
    const target = vo2Target(age, profile.sex);
    comps.push({
      name: "Cardio fitness",
      value: `est. VO₂max ${round(vo2)} · fitness age ${Math.round(fitnessAge(vo2, profile.sex))}${fitnessAge(vo2, profile.sex) <= 20 ? " or less" : ""}`,
      years: yrs(Math.pow(0.87, (vo2 - target) / 3.5)), // Kodama 2009: −13% mortality per +1 MET
    });
    comps.push({ name: "Resting heart rate", value: `${round(rhr, 1)} bpm while asleep · ${devName}, ${rhrVals.length} nights`, years: yrs(Math.pow(1.09, (Math.max(rhr, 45) - 60) / 10)) }); // Zhang 2016
  }
  if (isNum(steps)) comps.push({ name: "Daily steps", value: `${Math.round(steps).toLocaleString()} median`, years: yrs(Math.exp(stepsLogHR(steps) - stepsLogHR(8000))) });
  if (isNum(sleepH)) comps.push({ name: "Sleep duration", value: `${round(sleepH, 1)} h median`, years: yrs(sleepH < 6 ? 1.12 : sleepH < 7 ? 1.05 : sleepH > 9 ? 1.3 : 1) }); // Cappuccio 2010
  if (isNum(sri)) comps.push({ name: "Sleep regularity (SRI)", value: `${Math.round(sri)} / 100 (population median 81)`, years: yrs(Math.exp(sriLogHR(sri) - sriLogHR(81))) });
  if (comps.length < 2) return null;
  const total = comps.reduce((s, c) => s + c.years, 0);
  return {
    age: age + total,
    chrono: age,
    basis: { device: devName, rhrNights: rhrVals.length },
    components: comps.sort((a, b) => a.years - b.years),
    note: "Built like WHOOP Age: each metric's published link with lifespan (vs a healthy target) is turned into years with the Gompertz law, at 60% weight because the metrics overlap. Sources: Paluch 2022 (steps), Windred 2024 (sleep regularity), Zhang 2016 (resting HR), Kodama 2009 (fitness), Cappuccio 2010 (sleep). VO₂max is estimated from resting HR (±10 years of uncertainty), and these studies were mostly on older adults, so read it as a direction, not a diagnosis.",
  };
}
