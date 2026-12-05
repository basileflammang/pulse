"""Reference implementations for tools/validate/training.mjs (training load / strain / recovery).

Usage:  python training.py <in.json> <out.json>            (numpy + scipy required)
        python training.py --zones <heart_rate.csv> <bundle.json> <whoop workouts.csv> <whoop cycles.csv>

What runs here, and why it counts as a reference for js/algos/training.js:
  * geniemax_*  — line-by-line Python transliteration of satayutata/geniemax-core (MIT, commit 4765501):
                  Physiology.banisterTRIMP, Scores.strain/calibrateTau/performanceModel/recovery, RollingBaseline,
                  RecoveryEngine.process. (The Swift package itself was not compiled in this environment.)
  * scipy       — independent numerics: scipy.stats.norm.cdf for Φ, scipy.integrate.quad for the zone-averaged
                  Banister weight, scipy.stats pearson/spearman, scipy.optimize.least_squares for the 5-parameter
                  Banister impulse-response fit (multi-start incl. GoldenCheetah's priors τ1=50, τ2=11).
  * openstrap_* — independent numpy implementation written from OpenStrap/analytics' documentation comments
                  (AGPL: the Dart code was read for semantics, nothing copied) + its published test expectations.
  * --zones     — the empirical check of WHOOP / Fitbit heart-rate-zone definitions against raw heart rate.
"""
import json, math, sys

import numpy as np
from scipy import integrate, optimize, stats


# ----------------------------------------------------------------------------- geniemax-core transliteration
def geniemax_banister_trimp(dt_min, hrr, male=True):
    x = max(0.0, min(1.0, hrr))
    factor = 0.64 * math.exp(1.92 * x) if male else 0.86 * math.exp(1.67 * x)
    return max(0.0, dt_min) * x * factor


def geniemax_strain(trimp, tau):
    return 21 * (1 - math.exp(-trimp / tau))


def geniemax_calibrate_tau(whoop_strain, trimp):
    return -trimp / math.log(1 - whoop_strain / 21)


def geniemax_performance_model(loads, ctl_tau=42.0, atl_tau=7.0):
    kc, ka = math.exp(-1 / ctl_tau), math.exp(-1 / atl_tau)
    ctl = atl = 0.0
    out = []
    for L in loads:
        ctl = ctl * kc + L * (1 - kc)
        atl = atl * ka + L * (1 - ka)
        out.append((ctl, atl, ctl - atl))
    return out


class RollingBaseline:
    def __init__(self, alpha=0.25):
        self.alpha, self.n, self.mean, self.variance = alpha, 0, 0.0, 0.0

    @property
    def sd(self):
        return math.sqrt(self.variance)

    @property
    def ready(self):
        return self.n >= 7

    def update(self, x):
        self.n += 1
        if self.n == 1:
            self.mean, self.variance = x, 0.0
            return
        d = x - self.mean
        self.mean += self.alpha * d
        self.variance = (1 - self.alpha) * (self.variance + self.alpha * d * d)

    def z(self, x):
        return (x - self.mean) / self.sd if (self.ready and self.sd > 0) else None


def geniemax_recovery(zh, zr, zrr, zs, w=(0.55, 0.20, 0.10, 0.15)):
    return 100 * stats.norm.cdf(w[0] * zh - w[1] * zr - w[2] * zrr + w[3] * zs)


def sleep_score(n):
    if n.get("sleepPerf") is not None:
        return n["sleepPerf"]
    if n.get("asleep") is not None:
        need = n["need"] if n.get("need") else 480
        return min(100.0, 100 * n["asleep"] / need)
    return None


def geniemax_recovery_series(nights):
    """RecoveryEngine.process applied night by night; baselines restart on a device change (as the JS does)."""
    out, src, st = [], None, None
    for n in nights:
        if n["src"] != src:
            src = n["src"]
            st = dict(hrv=RollingBaseline(0.25), rhr=RollingBaseline(0.0645), resp=RollingBaseline(0.0645), sleep=RollingBaseline(0.0645))
        if n.get("hrv") is None or n.get("rhr") is None:
            out.append(None)
            continue
        ln = math.log(max(n["hrv"], 1))
        ss = sleep_score(n)
        zh, zr = st["hrv"].z(ln), st["rhr"].z(n["rhr"])
        zrr = st["resp"].z(n["resp"]) if n.get("resp") is not None else None
        zs = st["sleep"].z(ss) if ss is not None else None
        st["hrv"].update(ln)
        st["rhr"].update(n["rhr"])
        if n.get("resp") is not None:
            st["resp"].update(n["resp"])
        if ss is not None:
            st["sleep"].update(ss)
        out.append(None if zh is None or zr is None else float(geniemax_recovery(zh, zr, zrr or 0, zs or 0)))
    return out


# ------------------------------------------------------------------------------- OpenStrap (from documentation)
def robust_z(x, base):
    base = np.asarray(base, float)
    if len(base) < 2:
        return None
    m = np.median(base)
    mad = np.median(np.abs(base - m))
    return (x - m) / (1.4826 * mad) if mad > 0 else None


def below_quantum(base, q=1.0):
    base = np.asarray(base, float)
    on = np.sum(np.abs(base / q - np.round(base / q)) <= 1e-9)
    if on * 2 < len(base):
        return False
    return len(base) < 2 or np.std(base, ddof=1) < q


def openstrap_readiness_series(nights, window=28, min_base=14):
    W = dict(hrv=0.4, rhr=0.3, resp=0.2)
    SIGN = dict(hrv=1, rhr=-1, resp=-1)
    out, src, hist = [], None, None
    for n in nights:
        if n["src"] != src:
            src = n["src"]
            hist = dict(hrv=[], rhr=[], resp=[], z=[])
        val = dict(hrv=math.log(n["hrv"]) if n.get("hrv") else None, rhr=n.get("rhr"), resp=n.get("resp"))
        oz = {}
        for k in ("hrv", "rhr", "resp"):
            v, base = val[k], hist[k][-window:]
            if v is None or len(base) < min_base:
                continue
            if k == "rhr" and below_quantum(base):
                continue
            z = robust_z(v, base)
            if z is None:
                s = np.std(base, ddof=1)
                z = (v - np.mean(base)) / s if s > 0 else None
            if z is not None:
                oz[k] = SIGN[k] * z
        auto = [k for k in ("hrv", "rhr") if k in oz]
        wsum = (0.7 if auto else 0) + (0.2 if "resp" in oz else 0)
        res = (None, None)
        if len(oz) >= 2 and wsum >= 0.5:
            z = ((0.7 * np.mean([oz[k] for k in auto]) if auto else 0) + (0.2 * oz["resp"] if "resp" in oz else 0)) / wsum
            zh = np.asarray(hist["z"][-window:])
            if len(zh) >= 14:
                c = np.median(zh)
                sig = max(0.3, 1.4826 * np.median(np.abs(zh - c)))
                score = 100 / (1 + math.exp(-0.65 * (z - np.clip(c, -0.5, 0.5)) / sig))
            else:
                score = 100 / (1 + math.exp(-z))
            res = (float(score), float(z))
            hist["z"].append(z)
        out.append(res)
        for k in ("hrv", "rhr", "resp"):
            if val[k] is not None:
                hist[k].append(val[k])
    return out


def plews_series(nights, baseline=60, min_n=14):
    out, src, hist = [], None, []
    for n in nights:
        if n["src"] != src:
            src, hist = n["src"], []
        if not n.get("hrv"):
            out.append(None)
            continue
        ln = math.log(n["hrv"])
        base = np.asarray(hist[-baseline:])
        score = None
        if len(base) >= min_n and np.std(base) > 0:
            score = float(100 * stats.norm.cdf((ln - base.mean()) / np.std(base)))
        out.append(score)
        hist.append(ln)
    return out


# ------------------------------------------------------------------------------------------- Banister model
def impulses(loads, t1, t2, lag=1):
    n = len(loads)
    g = np.zeros(n)
    h = np.zeros(n)
    G = H = 0.0
    e1, e2 = math.exp(-1 / t1), math.exp(-1 / t2)
    for i, w in enumerate(loads):
        G = G * e1 + w
        H = H * e2 + w
        g[i], h[i] = G, H
    gl = np.zeros(n)
    hl = np.zeros(n)
    gl[lag:], hl[lag:] = g[: n - lag], h[: n - lag]
    return gl, hl


def banister_sse(p, loads, idx, y, lag):
    p0, k1, k2, t1, t2 = p
    g, h = impulses(loads, t1, t2, lag)
    return p0 + k1 * g[idx] - k2 * h[idx] - y


def scipy_banister(loads, perf, idx, js_fit, lag=1):
    loads = np.asarray(loads, float)
    idx = np.asarray(idx, int)
    y = np.asarray([perf[i] for i in idx], float)
    starts = [[float(np.mean(y)), 0.1, 0.1, 50.0, 11.0], [js_fit["p0"], js_fit["k1"], js_fit["k2"], js_fit["tau1"], js_fit["tau2"]]]
    for t1 in (5.0, 15.0, 42.0):
        for t2 in (2.0, 7.0):
            if t2 < t1:
                starts.append([float(np.mean(y)), 0.05, 0.05, t1, t2])
    best = None
    for s0 in starts:
        try:
            r = optimize.least_squares(banister_sse, s0, args=(loads, idx, y, lag),
                                       bounds=([-np.inf, 0, 0, 0.5, 0.5], [np.inf, np.inf, np.inf, 200, 200]))
        except Exception:
            continue
        sse = float(np.sum(r.fun ** 2))
        if best is None or sse < best[0]:
            best = (sse, r.x.tolist())
    return {"sse": best[0], "params": dict(zip(["p0", "k1", "k2", "tau1", "tau2"], best[1]))}


# --------------------------------------------------------------------------------------------------- main
def main(inp_path, out_path):
    J = json.load(open(inp_path))
    out = {}

    # 1. geniemax primitives on the JS test grid
    out["genie_trimp"] = [geniemax_banister_trimp(c["dt"], c["hrr"], c["male"]) for c in J["trimpCases"]]
    out["genie_strain"] = [geniemax_strain(c["trimp"], c["tau"]) for c in J["strainCases"]]
    out["genie_tau"] = [geniemax_calibrate_tau(c["strain"], c["trimp"]) for c in J["tauCases"]]
    pm = geniemax_performance_model(J["loads"])
    out["genie_ctl"] = [p[0] for p in pm]
    out["genie_atl"] = [p[1] for p in pm]
    out["genie_recovery"] = geniemax_recovery_series(J["nights"])

    # 2. scipy numerics
    out["phi"] = [float(stats.norm.cdf(z)) for z in J["phiGrid"]]
    zw = []
    for c in J["zoneCases"]:
        b = 1.92 if c["sex"] == "M" else 1.67
        k = 0.64 if c["sex"] == "M" else 0.86
        a, bb = max(0, min(1, c["x1"])), max(0, min(1, c["x2"]))
        v, _ = integrate.quad(lambda x: x * k * math.exp(b * x), a, bb)
        zw.append(v / (bb - a))
    out["zoneWeight"] = zw
    x, y = np.asarray(J["corr"]["x"], float), np.asarray(J["corr"]["y"], float)
    out["pearson"] = float(stats.pearsonr(x, y)[0])
    out["spearman"] = float(stats.spearmanr(x, y)[0])

    # 3. OpenStrap + Plews independent implementations
    os_ = openstrap_readiness_series(J["nights"])
    out["openstrap_score"] = [s for s, _ in os_]
    out["openstrap_z"] = [z for _, z in os_]
    out["plews"] = plews_series(J["nights"])

    # 4. Banister fits: scipy multi-start nonlinear least squares on the same training rows
    out["banister"] = {}
    for name, case in J["banister"].items():
        out["banister"][name] = scipy_banister(case["loads"], case["perf"], case["idx"], case["js"])
    json.dump(out, open(out_path, "w"))


# ------------------------------------------------------------------------------------ zone-definition probe
def zones_probe(hr_csv, bundle_path, whoop_workouts, whoop_cycles):
    import bisect, csv, datetime as dt, statistics as st

    def pt(s):
        return dt.datetime.strptime(s, "%Y-%m-%d %H:%M:%S %z").timestamp()

    W, F = ([], []), ([], [])
    with open(hr_csv) as f:
        r = csv.reader(f)
        next(r)
        for row in r:
            tgt = F if row[4] == "Google Health" else W
            tgt[0].append(pt(row[0]))
            tgt[1].append(float(row[2]))
    for T in (W, F):
        o = np.argsort(T[0])
        T[0][:] = list(np.asarray(T[0])[o])
        T[1][:] = list(np.asarray(T[1])[o])
    cyc = {r["Cycle start time"][:10]: r for r in csv.DictReader(open(whoop_cycles))}
    rows = []
    for w in csv.DictReader(open(whoop_workouts)):
        tz = w["Cycle timezone"].replace("UTC", "").replace(":", "")
        s = dt.datetime.strptime(w["Workout start time"] + " " + tz, "%Y-%m-%d %H:%M:%S %z").timestamp()
        e = dt.datetime.strptime(w["Workout end time"] + " " + tz, "%Y-%m-%d %H:%M:%S %z").timestamp()
        i, j = bisect.bisect_left(W[0], s), bisect.bisect_right(W[0], e)
        if j - i < 100:
            continue
        c = cyc.get(w["Cycle start time"][:10])
        rhr = float(c["Resting heart rate (bpm)"]) if c and c["Resting heart rate (bpm)"] else 50
        rows.append((np.asarray(W[1][i:j]), [float(w[f"HR Zone {k} %"] or 0) for k in range(1, 6)], rhr))
    res = {"whoop_matched": len(rows), "whoop": []}
    for basis in ("hrmax", "hrr"):
        for hm in range(185, 226, 3):
            errs = []
            for seg, z, rhr in rows:
                th = [(p * hm if basis == "hrmax" else rhr + p * (hm - rhr)) for p in (0.5, 0.6, 0.7, 0.8, 0.9)] + [999]
                f = [100 * np.mean((seg >= th[k]) & (seg < th[k + 1])) for k in range(5)]
                errs.append(sum(abs(f[k] - z[k]) for k in range(5)))
            res["whoop"].append({"basis": basis, "hrMax": hm, "medianL1pct": round(float(np.median(errs)), 1)})
    B = json.load(open(bundle_path))
    frows = []
    for d in B["days"]:
        for w in (d.get("f") or {}).get("workouts") or []:
            if not w.get("hrz") or w["min"] < 10:
                continue
            s = dt.datetime.fromisoformat(w["start"]).timestamp()
            i, j = bisect.bisect_left(F[0], s), bisect.bisect_right(F[0], s + w["min"] * 60)
            if j - i <= 5:
                continue
            t, h = np.asarray(F[0][i:j]), np.asarray(F[1][i:j])
            frows.append((h[:-1], np.minimum(60, np.diff(t)) / 60, w["hrz"], w["min"], (d.get("f") or {}).get("rhr") or 52))
    res["fitbit_matched"] = len(frows)
    cands = {"documented_AZM_hrr_40_60_85(HRmax 196)": ("hrr", 196, (0.4, 0.6, 0.85)), "fitted_hrmax_50_65_85(HRmax 205)": ("hrmax", 205, (0.5, 0.65, 0.85)),
             "fitted_hrmax_50_65_85(HRmax 201)": ("hrmax", 201, (0.5, 0.65, 0.85))}
    res["fitbit"] = {}
    for name, (basis, hm, b) in cands.items():
        errs = []
        for h, dtm, z, m, rhr in frows:
            th = [(p * hm if basis == "hrmax" else rhr + p * (hm - rhr)) for p in b] + [999]
            f = [float(np.sum(dtm[(h >= th[k]) & (h < th[k + 1])])) for k in range(3)]
            errs.append(sum(abs(f[k] - z[k + 1]) for k in range(3)) / max(1, m) * 100)
        res["fitbit"][name] = round(float(np.median(errs)), 1)
    print(json.dumps(res))


if __name__ == "__main__":
    if sys.argv[1] == "--zones":
        zones_probe(*sys.argv[2:6])
    else:
        main(sys.argv[1], sys.argv[2])
