#!/usr/bin/env node
/**
 * Validation of js/algos/anomaly.js against the ORIGINAL implementations.
 *
 *   node tools/validate/anomaly.mjs --wd <WearableDetection clone> --ad <AnomalyDetect clone> \
 *        --ns <wearable-infection clone> --py <python with scikit-learn+pandas+statsmodels> \
 *        [--py-old <python with scikit-learn<=1.5>] [--health <combined_health_csv dir>] \
 *        [--bundle <pulse_history.json>] [--tmp <scratch dir>] [--run-original --rlibs <R lib with xts>]
 *
 * Clone the three repos OUTSIDE the app repo:
 *   git clone https://github.com/mwgrassgreen/WearableDetection
 *   git clone https://github.com/gireeshkbogu/AnomalyDetect
 *   git clone https://github.com/StanfordBioinformatics/wearable-infection
 *   python3 -m venv venv && venv/bin/pip install numpy pandas scikit-learn statsmodels
 *
 * Checks
 *  A. RHR-Diff + CuSum (minute port) on the authors' example participant vs the result CSVs committed by
 *     the authors in WearableDetection/result/ (output of their R code). Optional --run-original re-runs
 *     their R code (tools/validate/anomaly.R) and compares every residual / CuSum value / p-value.
 *     Also: hourly-sufficient-statistics mode vs minute mode on the same data.
 *  B. HROS-AD: scikit-learn EllipticEnvelope pipeline (tools/validate/anomaly_hros.py, pandas/statsmodels/
 *     sklearn from PyPI) vs the JS port on the AnomalyDetect example participants (+ the user's data).
 *  C. NightSignal: hand-derived DFA cases + example data (and the original script with --run-original).
 *  D. The user's own data (private; only aggregates are printed, nothing is written into the repo).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';
import * as A from '../../js/algos/anomaly.js';

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i];
  if (!k.startsWith('--')) continue;
  const v = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : true;
  args[k.slice(2)] = v;
}
const TMP = args.tmp || fs.mkdtempSync(path.join(os.tmpdir(), 'anomaly-val-'));
fs.mkdirSync(TMP, { recursive: true });
const log = (...a) => console.log(...a);
let failures = 0;
const check = (name, ok, extra = '') => { log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); if (!ok) failures++; };

// ------------------------------------------------------------------ loaders
function csvRows(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
  const hdr = lines[0].replace(/"/g, '').split(',');
  return lines.slice(1).map((l) => { const c = l.replace(/"/g, '').split(','); const o = {}; hdr.forEach((h, i) => (o[h] = c[i])); return o; });
}
/** R-format pair (datetime,heartrate / datetime,steps per minute) -> minute data exactly like dat.format.fn */
function loadMinutePair(hrFile, stFile) {
  const hrRows = csvRows(hrFile).map((r) => ({ start: r.datetime, value: +r.heartrate }));
  const md = A.minuteDataFromRecords(hrRows, []);
  for (const r of csvRows(stFile)) {
    if (r.datetime.slice(17, 19) !== '00') continue;
    const d = r.datetime.slice(0, 10), m = +r.datetime.slice(11, 13) * 60 + +r.datetime.slice(14, 16);
    (md.steps[d] || (md.steps[d] = new Float64Array(1440)))[m] = +r.steps;
  }
  return md;
}
async function* streamCsv(file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  let hdr = null;
  for await (const line of rl) {
    if (!hdr) { hdr = line.split(','); continue; }
    const c = line.split(',');
    yield { start: c[0], end: c[1], value: +c[2], source: c[4] };
  }
}
const maxAbs = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) { const x = a[i], y = b[i]; if (Number.isNaN(x) && Number.isNaN(y)) continue; m = Math.max(m, Math.abs(x - y)); } return m; };

// ------------------------------------------------------------------ A. WearableDetection
if (args.wd) {
  log('\n=== A. RHR-Diff + CuSum vs mwgrassgreen/WearableDetection (authors\' published output) ===');
  const md = loadMinutePair(path.join(args.wd, 'data/AHYIJDV_hr.csv'), path.join(args.wd, 'data/AHYIJDV_steps.csv'));
  let t = Date.now();
  const st = A.wearableStats({ minute: md });
  const det = A.cusumDetection(st);
  log(`JS stats ${Date.now() - t} ms, ${st.cusum.length} CuSum hours, ${st.nDays} days`);
  const ref = csvRows(path.join(args.wd, 'result/CuSum_online_detection.csv'));
  check('CuSum: same number of alarms', ref.length === det.alarms.length, `${det.alarms.length} vs R ${ref.length}`);
  let dmax = 0;
  ref.forEach((r, i) => {
    const j = det.alarms[i] || {};
    const same = r['alarming time'] === j.alarmTime && +r['alarming hour'] === j.alarmHour && +r['duration hours to max'] === j.hoursToMax && +r['total hours'] === j.totalHours;
    dmax = Math.max(dmax, Math.abs(+r['max CuSum statistics'] - j.maxCusum), Math.abs(+r['CuSum statistics at alarm'] - j.cusumAtAlarm), Math.abs(+r['p-value'] - j.pAtAlarm));
    check(`CuSum alarm ${i + 1} ${r['alarming time']} time/hour/duration/total identical`, same);
  });
  check('CuSum: max |diff| of statistics (R printed with 2 decimals)', dmax <= 0.005 + 1e-9, `max abs diff ${dmax.toExponential(2)}`);
  t = Date.now();
  const rd = A.rhrDiffDetection(st, { B: 1000, seed: 1 });
  log(`JS rank scan ${Date.now() - t} ms (n=${rd.n}, Q=${rd.Q}, critical value ${rd.crit.toFixed(1)} from 1000 seeded permutations)`);
  const rr = csvRows(path.join(args.wd, 'result/RHRDiff_offline_detection.csv'));
  check('RHR-Diff: same number of intervals', rr.length === rd.intervals.length, `${rd.intervals.length} vs R ${rr.length}`);
  let smax = 0;
  rr.forEach((r, i) => {
    const j = rd.intervals[i] || {};
    smax = Math.max(smax, Math.abs(+r['rank scan test statistics'] - j.stat));
    check(`RHR-Diff interval ${i + 1} ${r['staring time of detected interval']} -> ${r['ending time of detected interval']}`, r['staring time of detected interval'] === j.start && r['ending time of detected interval'] === j.end && +r['p-value'] === j.p);
  });
  check('RHR-Diff: max |diff| rank-scan statistic (R printed with 3 decimals)', smax <= 0.0005 + 1e-9, `max abs diff ${smax.toExponential(2)}`);

  // hourly sufficient statistics vs minute
  const hourly = A.buildAnomalyHourly(md);
  const sh = A.wearableStats({ hourly });
  const dh = A.cusumDetection(sh);
  const idx = new Map(st.names.map((n, i) => [n, i]));
  let after = 0, worst = 0;
  const cut = A.addDays(st.firstDay, 56);
  sh.names.forEach((n, i) => { if (n >= cut && idx.has(n)) { after++; worst = Math.max(worst, Math.abs(sh.cusum[i] - st.cusum[idx.get(n)])); } });
  log(`hourly mode: ${dh.alarms.length} alarms (${dh.alarms.map((a) => a.alarmTime).join(', ')}); minute mode: ${det.alarms.map((a) => a.alarmTime).join(', ')}`);
  let lastDiff = null;
  sh.names.forEach((n, i) => { if (idx.has(n) && Math.abs(sh.cusum[i] - st.cusum[idx.get(n)]) > 1e-6) lastDiff = n; });
  log(`hourly vs minute CuSum: max abs diff after day 56 ${worst.toExponential(2)} over ${after} h; last differing hour ${lastDiff} (the original smooths only the initial 28-day baseline; once those days have slid out and the CuSum run has reset, hourly == minute)`);

  if (args['run-original']) {
    const out = path.join(TMP, 'wd-example');
    execFileSync('Rscript', [path.join(path.dirname(new URL(import.meta.url).pathname), 'anomaly.R'), path.join(args.wd, 'R/detection_fn.R'), path.join(args.wd, 'data/AHYIJDV_hr.csv'), path.join(args.wd, 'data/AHYIJDV_steps.csv'), out], { env: { ...process.env, R_LIBS: args.rlibs || process.env.R_LIBS || '' }, stdio: 'inherit' });
    const rc = csvRows(path.join(out, 'R_cusum.csv'));
    const jc = new Map(st.names.map((n, i) => [n, i]));
    let dc = 0, dp = 0, di = 0;
    for (const r of rc) { const i = jc.get(r.name); if (i == null) { di++; continue; } dc = Math.max(dc, Math.abs(+r.cusum - st.cusum[i])); if (r.pval !== 'NA') dp = Math.max(dp, Math.abs(+r.pval - st.pval[i])); if (+r.ind !== st.ind[i]) di++; }
    check('original R run: every CuSum value / run index / p-value', di === 0 && dc < 1e-8 && dp < 1e-8, `max |dCuSum| ${dc.toExponential(2)} max |dp| ${dp.toExponential(2)} mismatched ${di}`);
  }
}

// ------------------------------------------------------------------ B. HROS-AD
function runPy(py, rows, tag) {
  const f = path.join(TMP, `hros-${tag}.csv`), o = path.join(TMP, `hros-${tag}-out.csv`);
  const pad = (x) => String(x).padStart(2, '0');
  const lines = ['datetime,heartrate,steps'];
  for (const r of rows) { const d = new Date(r.t); lines.push(`${d.toISOString().slice(0, 10)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())},${r.hr},${r.steps}`); }
  fs.writeFileSync(f, lines.join('\n'));
  const meta = JSON.parse(execFileSync(py, ['-I', path.join(path.dirname(new URL(import.meta.url).pathname), 'anomaly_hros.py'), f, o], { encoding: 'utf8' }).trim().split('\n').pop());
  const out = csvRows(o).map((r) => ({ time: r.datetime.length === 10 ? r.datetime + ' 00:00:00' : r.datetime, z0: +r.heartrate, z1: +r.steps, label: +r.anomaly }));
  return { meta, out };
}
function compareHros(py, rows, tag, pyOld) {
  for (const [p, which] of [[py, 'new'], [pyOld, 'old']]) {
    if (!p) continue;
    const t0 = Date.now();
    const ref = runPy(p, rows, tag + which);
    const ver = ref.meta.sklearn.split('.').map(Number);
    const correction = ver[0] < 1 || (ver[0] === 1 && ver[1] <= 5) ? 'median' : 'consistency';
    const t = Date.now();
    const js = A.hrosAD(rows, { correction });
    const ms = Date.now() - t;
    let agree = 0, dz = 0;
    const n = Math.min(js.hours.length, ref.out.length);
    let timeOk = js.hours.length === ref.out.length;
    for (let i = 0; i < n; i++) {
      if (js.hours[i].time !== ref.out[i].time) timeOk = false;
      if (js.hours[i].label === ref.out[i].label) agree++;
      dz = Math.max(dz, Math.abs(js.hours[i].zHros - ref.out[i].z0), Math.abs(js.hours[i].zSteps - ref.out[i].z1));
    }
    const jsA = js.hours.filter((x) => x.label === -1).length;
    log(`[${tag}] sklearn ${ref.meta.sklearn} (${correction} correction): ${n} hours, JS ${ms} ms, py total ${t - t0} ms`);
    check(`[${tag}] same hourly index`, timeOk, `${js.hours.length} vs ${ref.out.length}`);
    check(`[${tag}] standardized features max |diff|`, dz < 1e-6, dz.toExponential(2));
    check(`[${tag}] EllipticEnvelope labels identical`, agree === n, `${agree}/${n} agree; outliers JS ${jsA} vs sklearn ${ref.meta.n_anomalies}`);
    const dl = Math.max(...js.location.map((v, i) => Math.abs(v - ref.meta.location[i])));
    check(`[${tag}] robust location max |diff|`, dl < 1e-6, dl.toExponential(2));
  }
}
if (args.ad && args.py) {
  log('\n=== B. HROS-AD vs scikit-learn EllipticEnvelope pipeline (gireeshkbogu/AnomalyDetect) ===');
  for (const id of ['AJWW3IY', 'AHYIJDV']) {
    // pd.merge(hr, steps, left_index=True, right_index=True): exact timestamp join
    const steps = new Map(csvRows(path.join(args.ad, `data/${id}_steps.csv`)).map((r) => [r.datetime, +r.steps]));
    const rows = [];
    for (const r of csvRows(path.join(args.ad, `data/${id}_hr.csv`))) if (steps.has(r.datetime)) rows.push({ t: Date.parse(r.datetime.replace(' ', 'T') + 'Z'), hr: +r.heartrate, steps: steps.get(r.datetime) });
    compareHros(args.py, rows, id, args['py-old']);
  }
}

// ------------------------------------------------------------------ C. NightSignal
log('\n=== C. NightSignal DFA (StanfordBioinformatics/wearable-infection nightsignal.py) ===');
{
  // hand-derived from nightsignal.py: baseline = int(running median incl. the night), potential red avg>=med+4,
  // yellow avg>=med+3, alert on the 2nd consecutive potential night; Fitbit imputes single missing nights as int.
  const base = ['2024-01-01', '2024-01-02', '2024-01-03', '2024-01-04', '2024-01-05', '2024-01-06', '2024-01-07', '2024-01-08', '2024-01-09', '2024-01-10'];
  const vals = [60, 60, 60, 60, 60, 60, 66, 66, 64, 60];
  // medians: ...,60 | 60 (7 vals: six 60 + 66) | 60 | 60 | 60 ; potential red 01-07,01-08,01-09 (64>=64)
  const ns = A.nightSignal(base.map((d, i) => ({ d, avg: vals[i] })));
  check('red alerts on 2nd and 3rd consecutive elevated nights', JSON.stringify(ns.red) === JSON.stringify(['2024-01-08', '2024-01-09']), JSON.stringify(ns.red));
  check('no yellow when red', ns.yellow.length === 0);
  const ns2 = A.nightSignal(base.map((d, i) => ({ d, avg: [60, 60, 60, 60, 60, 60, 63, 63, 60, 60][i] })));
  check('yellow (+3) on 2nd consecutive night', JSON.stringify(ns2.yellow) === JSON.stringify(['2024-01-08']) && ns2.red.length === 0, JSON.stringify(ns2.yellow));
  const ns3 = A.nightSignal([{ d: '2024-01-01', avg: 60 }, { d: '2024-01-03', avg: 63 }, { d: '2024-01-04', avg: 61 }]);
  check('Fitbit imputation of a single missing night = int((a+b)/2)', ns3.days.find((x) => x.d === '2024-01-02')?.avg === 61, JSON.stringify(ns3.days));
  const ns4 = A.nightSignal([{ d: '2024-01-01', avg: 60 }, { d: '2024-01-03', avg: 63 }, { d: '2024-01-04', avg: 61 }], { device: 'AppleWatch' });
  check('AppleWatch imputation keeps the .5', ns4.days.find((x) => x.d === '2024-01-02')?.avg === 61.5);
  check('empty input handled', A.nightSignal([]).days.length === 0);
  if (args.ns) {
    const fit = csvRows(path.join(args.ns, 'P682517-Fitbit-rhr.csv'));
    const md = { dates: [], hr: {}, steps: {} };
    for (const r of fit) { const d = r.Datetime.slice(0, 10), m = +r.Datetime.slice(11, 13) * 60 + +r.Datetime.slice(14, 16); if (!md.hr[d]) { md.hr[d] = new Float64Array(1440).fill(NaN); md.steps[d] = new Float64Array(1440); md.dates.push(d); } md.hr[d][m] = +r.HR_Value; md.steps[d][m] = +r.ST_Value; }
    const n1 = A.nightSignal(A.nightlyFromMinutes(md), { device: 'Fitbit' });
    log(`example P682517 (Fitbit): ${n1.days.length} nights, red ${n1.red.length}, yellow ${n1.yellow.length}, episodes ${n1.episodes.map((e) => `${e.start}..${e.end}`).join(' ')}`);
    // the README publishes the alert file of this example for 2025-07-25..2025-08-25
    const readme = fs.readFileSync(path.join(args.ns, 'README.md'), 'utf8');
    const pub = [...readme.matchAll(/"date": "([0-9-]{10})", "alert": "([012])"/g)].map((m) => [m[1], +m[2]]);
    const mineMap = new Map(n1.days.map((x) => [x.d, x.alert]));
    const bad = pub.filter(([d, a]) => mineMap.get(d) !== a);
    check('NightSignal Fitbit example vs alert file published in README', pub.length > 0 && bad.length === 0, `${pub.length - bad.length}/${pub.length} nights identical${bad.length ? ' mismatches ' + JSON.stringify(bad) : ''}`);
    const aw = A.nightSignal(A.nightlyFromAppleWatch(csvRows(path.join(args.ns, 'P355472-AppleWatch-hr.csv')).map((r) => ({ date: r.Start_Date, time: r.Start_Time, hr: r.Heartrate })), csvRows(path.join(args.ns, 'P355472-AppleWatch-st.csv')).map((r) => ({ startDate: r.Start_Date, startTime: r.Start_Time, endDate: r.End_Date, endTime: r.End_Time }))), { device: 'AppleWatch' });
    log(`example P355472 (AppleWatch): ${aw.days.length} nights, red ${aw.red.length}, yellow ${aw.yellow.length}, episodes ${aw.episodes.map((e) => `${e.start}..${e.end}`).join(' ')}`);
    if (args['run-original']) {
      for (const [tag, argv, js] of [['Fitbit', ['--device=Fitbit', '--restinghr=' + path.join(args.ns, 'P682517-Fitbit-rhr.csv')], n1], ['AppleWatch', ['--device=AppleWatch', '--heartrate=' + path.join(args.ns, 'P355472-AppleWatch-hr.csv'), '--step=' + path.join(args.ns, 'P355472-AppleWatch-st.csv')], aw]]) {
        const cwd = fs.mkdtempSync(path.join(TMP, 'ns-'));
        execFileSync(args.py, ['-I', path.join(args.ns, 'nightsignal.py'), ...argv], { cwd, stdio: 'ignore' });
        const ref = JSON.parse(fs.readFileSync(path.join(cwd, 'NS-signals.json'), 'utf8')).nightsignal.map((x) => [x.date.slice(0, 10), +x.val]);
        const mine = js.days.map((x) => [x.d, x.alert]);
        check(`original nightsignal.py ${tag}: identical alert per night`, JSON.stringify(ref) === JSON.stringify(mine), `${ref.length} nights`);
      }
    }
  }
}

// ------------------------------------------------------------------ D. user data
if (args.health) {
  log('\n=== D. Your data (aggregates only) ===');
  const rec = path.join(args.health, 'apple/records');
  let t = Date.now();
  const hrRows = [], stRows = [];
  for await (const r of streamCsv(path.join(rec, 'heart_rate.csv'))) hrRows.push(r);
  for await (const r of streamCsv(path.join(rec, 'step_count.csv'))) stRows.push(r);
  const md = A.minuteDataFromRecords(hrRows, stRows);
  const bySrc = {};
  for (const r of hrRows) bySrc[r.source] = (bySrc[r.source] || 0) + 1;
  log(`parsed ${hrRows.length} HR samples ${JSON.stringify(bySrc)} and ${stRows.length} step records in ${Date.now() - t} ms; HR days ${md.dates.length} (${md.dates[0]}..${md.dates.at(-1)})`);
  t = Date.now();
  const st = A.wearableStats({ minute: md });
  if (!st) log('not enough days for CuSum');
  else {
    const det = A.cusumDetection(st);
    log(`minute-level CuSum (${Date.now() - t} ms): ${st.nDays} days ${st.firstDay}..${st.lastDay}; candidate runs (p<0.01) ${det.candidates.length}; confirmed alarms ${det.alarms.length}`);
    for (const a of det.alarms) log(`  alarm ${a.alarmTime}  run ${a.runStart} -> ${a.runEnd} (${a.totalHours} h, peak ${a.maxTime}, max CuSum ${a.maxCusum.toFixed(1)})`);
    const rd = A.rhrDiffDetection(st, { B: 1000, seed: 1 });
    log(`RHR-Diff (B=1000): ${rd.intervals.length} intervals >= 24 h (crit ${rd.crit.toFixed(0)})`);
    for (const x of rd.intervals.slice(0, 15)) log(`  ${x.start} -> ${x.end}  stat ${x.stat.toFixed(0)} p ${x.p.toFixed(3)}`);
    const hourly = A.buildAnomalyHourly(md);
    const sh = A.wearableStats({ hourly });
    const dh = A.cusumDetection(sh);
    const idx = new Map(st.names.map((n, i) => [n, i]));
    let worst = 0, cnt = 0;
    const cut = A.addDays(st.firstDay, 56);
    sh.names.forEach((n, i) => { if (n >= cut && idx.has(n)) { cnt++; worst = Math.max(worst, Math.abs(sh.cusum[i] - st.cusum[idx.get(n)])); } });
    log(`hourly-summary mode: alarms ${dh.alarms.map((a) => a.alarmTime.slice(0, 10)).join(', ') || 'none'} (minute: ${det.alarms.map((a) => a.alarmTime.slice(0, 10)).join(', ') || 'none'}); CuSum max |diff| after day 56: ${worst.toExponential(2)} over ${cnt} h`);
    // hourly summaries round means/SDs to 3 decimals, so allow a small CuSum drift; same days, same alarms
    check('[user] hourly-summary mode == minute mode (days, alarm times, CuSum after day 56)', sh.nDays === st.nDays && JSON.stringify(dh.alarms.map((a) => a.alarmTime)) === JSON.stringify(det.alarms.map((a) => a.alarmTime)) && worst < 0.05, `days ${sh.nDays} vs ${st.nDays}, max |dCuSum| ${worst.toExponential(2)}`);
    const rdh = A.rhrDiffDetection(sh, { B: 400, seed: 1 });
    log(`hourly RHR-Diff (B=400): ${rdh.intervals.length} intervals`);
    // HROS on minute rows vs sklearn
    const rows = A.minuteRows(md);
    if (args.py) compareHros(args.py, rows, 'user-minute', args['py-old']);
    const hm = A.hrosAD(rows), hh = A.hrosADHourly(hourly);
    const mm = new Map(hm.hours.map((x) => [x.time, x.label]));
    let ag = 0, tot = 0;
    for (const x of hh.hours) if (mm.has(x.time)) { tot++; if (mm.get(x.time) === x.label) ag++; }
    log(`HROS hourly approximation vs minute: ${ag}/${tot} labels agree (${((100 * ag) / Math.max(1, tot)).toFixed(1)}%); anomalous hours minute ${hm.anomalies.length}, hourly ${hh.anomalies.length}`);
    // Pulse pipeline: quality-gated days, one run per segment (original restarts after >= 60-day gaps)
    const good = A.qualifiedDays({ minute: md });
    const segs = A.splitSegments(good).filter((s) => s.length > 28);
    log(`quality-gated days: ${good.length}; segments ${segs.map((s) => `${s[0]}..${s.at(-1)} (${s.length} d)`).join(', ')}`);
    for (const sg of segs) {
      const sm = A.wearableStats({ minute: md }, { dates: sg }), shh = A.wearableStats({ hourly }, { dates: sg });
      const dm = A.cusumDetection(sm), dhh = A.cusumDetection(shh);
      const rdm = A.rhrDiffDetection(sm, { B: 1000, seed: 1 });
      const rdh2 = A.rhrDiffDetection(shh, { B: 1000, seed: 1 });
      log(`  segment ${sg[0]}: CuSum candidates ${dm.candidates.length} (${dm.candidates.map((c) => c.alarmTime.slice(0, 13)).join(', ')}), alarms ${dm.alarms.length}; hourly-mode candidates ${dhh.candidates.length}`);
      log(`  RHR-Diff minute: ${rdm.intervals.map((x) => `${x.start.slice(0, 13)}->${x.end.slice(0, 13)} p${x.p.toFixed(3)}`).join('; ') || 'none'}`);
      log(`  RHR-Diff hourly: ${rdh2.intervals.map((x) => `${x.start.slice(0, 13)}->${x.end.slice(0, 13)} p${x.p.toFixed(3)}`).join('; ') || 'none'}`);
      const rm = new Map(sm.resNames.map((n, i) => [n, sm.res[i]]));
      let dz = 0, nz = 0;
      shh.resNames.forEach((n, i) => { const v = rm.get(n); if (v != null && Number.isFinite(v) && Number.isFinite(shh.res[i])) { nz++; dz = Math.max(dz, Math.abs(v - shh.res[i])); } });
      log(`  hourly vs minute residuals: max |diff| ${dz.toFixed(3)} SD over ${nz} h (baseline smoothing quirk only)`);
    }
    // NightSignal
    const nsMin = A.nightSignal(A.nightlyFromMinutes(md, { minMinutes: 120 }));
    log(`NightSignal on raw overnight HR (nights with >= 2 h zero-step HR): ${nsMin.days.length} nights, red ${nsMin.red.length}, yellow ${nsMin.yellow.length}`);
    for (const e of nsMin.episodes) log(`  ${e.start}..${e.end} ${e.days}d ${e.red ? 'red' : 'yellow'}${e.clustered ? ' clustered' : ''}`);
    if (args.bundle) {
      const bundle = JSON.parse(fs.readFileSync(args.bundle, 'utf8'));
      for (const [name, pick] of [['WHOOP rhr', (x) => x.w && x.w.rhr], ['Fitbit rhr', (x) => x.f && x.f.rhr]]) {
        const ns = A.nightSignal(A.nightlyFromDaily(bundle.days, pick));
        log(`NightSignal on ${name}: ${ns.days.length} nights, red ${ns.red.length}, yellow ${ns.yellow.length}`);
        for (const e of ns.episodes) log(`  ${e.start}..${e.end} ${e.days}d ${e.red ? 'red' : 'yellow'}${e.clustered ? ' clustered' : ''}`);
      }
      // summarize timing on what the app would hold (bundle + hourly summary)
      const hourlyJson = JSON.parse(JSON.stringify(hourly));
      log(`hourly summary size ${(JSON.stringify(hourlyJson).length / 1024).toFixed(0)} KB for ${Object.keys(hourlyJson).length} days`);
      t = Date.now();
      const s = A.summarize({ bundle, hourly: hourlyJson });
      log(`summarize(bundle + hourly): ${Date.now() - t} ms -> status ${s.status}; JSON ${JSON.stringify(s).length} bytes`);
      t = Date.now();
      const s2 = A.summarize({ bundle });
      log(`summarize(bundle only): ${Date.now() - t} ms -> status ${s2.status}`);
      log(`summarize({}) -> ${A.summarize({}).status}; summarize({hourly:{d:null}}) -> ${A.summarize({ hourly: { '2026-01-01': null } }).status}`);
      const sm = A.summarize({ bundle, minute: md });
      const shs = A.summarize({ bundle, hourly: hourlyJson });
      log(`summarize minute vs hourly: status ${sm.status}/${shs.status}; RHR-Diff intervals minute ${JSON.stringify(sm.rhrDiff && sm.rhrDiff.intervals.map((x) => x.start.slice(0, 10)))} hourly ${JSON.stringify(shs.rhrDiff && shs.rhrDiff.intervals.map((x) => x.start.slice(0, 10)))}`);
      log(`summarize headline: ${shs.status} - ${shs.headline}`);
    }
  }
}
log(`\n${failures ? failures + ' check(s) FAILED' : 'all checks passed'}  (scratch files in ${TMP})`);
process.exitCode = failures ? 1 : 0;
