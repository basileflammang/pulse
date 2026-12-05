"""
tools/validate/circadian.py - reference side of the circadian backtest.

Runs the ORIGINAL libraries on the inputs written by tools/validate/circadian.mjs
and writes their outputs as JSON:
  * pyActigraphy 1.2.2  (BaseRaw.IS / IV / L5 / M10 / RA, metrics._lmx onsets,
                          sleep.scoring.sri.sri)
  * CosinorPy 3.1       (cosinor1.test_cosinor_single, cosinor.fit_me n_components=2)
  * circadian 1.0.3     (Arcascope; models.Hannay19 integrate / cbt / dlmos)
  * scipy.signal.find_peaks

Venv recipe (Python 3.13; pyActigraphy needs pandas<2.3 and its 'accelerometer'
dependency pins an unbuildable scikit-learn, so install it without deps):
  python3 -m venv venv && venv/bin/pip install --no-deps pyActigraphy accelerometer
  venv/bin/pip install "pandas==2.2.3" "numpy<2.3" scipy statsmodels lmfit numba joblib \
      plotly pyexcel pyexcel-ods3 pyexcel-xlsx spm1d stochastic matplotlib seaborn pytz \
      tqdm imbalanced-learn CosinorPy circadian

Usage: python -I circadian.py in.json out.json
"""
import json
import sys
import warnings

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")
np.round_ = np.round  # CosinorPy 3.1 still calls np.round_ (removed in NumPy 2); same function

from pyActigraphy.io import BaseRaw  # noqa: E402
from pyActigraphy.metrics.metrics import _lmx  # noqa: E402
from pyActigraphy.sleep.scoring.sri import sri as pya_sri  # noqa: E402
from CosinorPy import cosinor, cosinor1  # noqa: E402
from circadian.models import Hannay19  # noqa: E402
from scipy.signal import find_peaks  # noqa: E402


def arr(x):
    return np.array([np.nan if v is None else v for v in x], dtype=float)


def num(x):
    x = float(x)
    return None if not np.isfinite(x) else x


def series(case):
    v = arr(case["values"])
    idx = pd.date_range("2000-01-03", periods=len(v), freq=f"{case['binMinutes']}min")
    return pd.Series(v, index=idx)


def nonparam(case):
    s = series(case)
    f = pd.Timedelta(minutes=case["binMinutes"])
    raw = BaseRaw("x", "x", "x", None, s.index[0], s.index[-1] - s.index[0], f, s, None)
    fr = f"{case['binMinutes']}min"
    l5s, _ = _lmx(s, "5h", lowest=True)
    m10s, _ = _lmx(s, "10h", lowest=False)
    return {
        "IS": num(raw.IS(freq=fr, binarize=False)),
        "IV": num(raw.IV(freq=fr, binarize=False)),
        "L5": num(raw.L5(binarize=False)),
        "M10": num(raw.M10(binarize=False)),
        "RA": num(raw.RA(binarize=False)),
        "L5start": l5s.total_seconds() / 3600,
        "M10start": m10s.total_seconds() / 3600,
    }


def cos1(case):
    x, y = arr(case["t"]), arr(case["y"])
    ok = ~np.isnan(y)
    df = pd.DataFrame({"x": x[ok], "y": y[ok]})
    results, amp, acr, st = cosinor1.test_cosinor_single(df, period=24)
    names = list(st["parameters"])
    i_m, i_a, i_c = names.index("Intercept"), names.index("amp"), names.index("acr")
    lo, hi = st["CI"]
    return {
        "mesor": num(st["values"][i_m]), "amplitude": num(amp), "acrophase": num(acr),
        "acrophaseHours": num(cosinor.acrophase_to_hours(acr, 24)),
        "seMesor": num(st["SE"][i_m]), "seAmp": num(st["SE"][i_a]), "seAcr": num(st["SE"][i_c]),
        "ciAmpLo": num(lo[i_a]), "ciAmpHi": num(hi[i_a]), "ciAcrLo": num(lo[i_c]), "ciAcrHi": num(hi[i_c]),
        "pAmp": num(st["p-values"][i_a]), "p": num(results.f_pvalue), "r2": num(results.rsquared),
    }


def cos2(case):
    x, y = arr(case["t"]), arr(case["y"])
    ok = ~np.isnan(y)
    _, stats, rp, _, _ = cosinor.fit_me(x[ok], y[ok], n_components=2, period=24, plot=False)
    return {
        "mesor": num(rp["mesor"]), "amplitude": num(rp["amplitude"]), "acrophase": num(rp["acrophase"]),
        "acrophaseHours": num(float(-rp["acrophase"] * 24 / (2 * np.pi)) % 24),
        "peaks": [float(p) for p in rp["peaks"]], "troughs": [float(p) for p in rp["troughs"]],
        "p": num(stats["p"]), "pReject": num(stats["p_reject"]), "SNR": num(stats["SNR"]),
        "RSS": num(stats["RSS"]), "residSE": num(stats["resid_SE"]), "ME": num(stats["ME"]),
    }


def sri_case(case):
    return {"SRI": num(pya_sri(series(case)))}


def peaks_case(case):
    x = arr(case["x"])
    kw = {}
    if case.get("height") is not None:
        kw["height"] = case["height"]
    if case.get("distance") is not None:
        kw["distance"] = case["distance"]
    p, _ = find_peaks(x, **kw)
    return {"peaks": [int(i) for i in p]}


def hannay_case(case):
    m = Hannay19()
    t, light = arr(case["time"]), arr(case["light"])
    ic = np.array(case["ic0"], dtype=float)
    per = case["spinPoints"]
    for _ in range(case["spinUpLoops"]):  # CircadianModel.equilibrate semantics
        sol = m.integrate(t[:per], ic, light[:per]).states
        ic = sol[-1, ...]
    traj = m.integrate(t, ic, light)
    st = traj.states
    stride = case.get("stride", 1)
    return {
        "icAfterSpinUp": [float(v) for v in ic],
        "R": [float(v) for v in st[::stride, 0]], "Psi": [float(v) for v in st[::stride, 1]],
        "n": [float(v) for v in st[::stride, 2]],
        "cbtmin": [float(v) for v in m.cbt(traj)], "dlmo": [float(v) for v in m.dlmos(traj)],
    }


HANDLERS = {"nonparam": nonparam, "cos1": cos1, "cos2": cos2, "sri": sri_case,
            "peaks": peaks_case, "hannay": hannay_case}


def main():
    cases = json.load(open(sys.argv[1]))
    out = []
    for c in cases:
        try:
            out.append({"id": c["id"], "ok": True, "res": HANDLERS[c["kind"]](c)})
        except Exception as e:  # report, keep going
            out.append({"id": c["id"], "ok": False, "err": repr(e)})
    json.dump(out, open(sys.argv[2], "w"))


if __name__ == "__main__":
    main()
