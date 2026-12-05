"""Reference side of tools/validate/timeseries.mjs.

Runs the ORIGINAL Python libraries on the exact inputs the JS port used and writes their
outputs as JSON.  Never run by the app; needs a venv with:
    pip install ruptures statsmodels pymannkendall numpy scipy

usage: python timeseries.py in.json out.json
"""
import json
import sys
import time

import numpy as np
import pymannkendall as mk
import ruptures as rpt
import scipy
import statsmodels
from scipy.stats import norm
from statsmodels.tsa.seasonal import MSTL, STL


def arr(v):
    return np.array([np.nan if x is None else x for x in v], dtype=float)


def stl_fit(y, period, kw, inner=None, outer=None):
    kw = dict(kw)
    kw.pop("period", None)
    return STL(y, period=period, **kw).fit(inner_iter=inner, outer_iter=outer)


def mstl_manual(y, periods, windows, per_period_kwargs, iterate=2):
    """statsmodels MSTL.fit() loop verbatim, but with per-period STL kwargs."""
    seasonal = np.zeros((len(periods), len(y)))
    deseas = y
    res = None
    for _ in range(iterate if len(periods) > 1 else 1):
        for i, p in enumerate(periods):
            deseas = deseas + seasonal[i]
            res = STL(deseas, period=p, seasonal=windows[i], **per_period_kwargs[str(p)]).fit()
            seasonal[i] = res.seasonal
            deseas = deseas - seasonal[i]
    return seasonal, res.trend, deseas - res.trend


def mk_out(r):
    return {k: (float(v) if not isinstance(v, (str, bool, np.bool_)) else (bool(v) if isinstance(v, (bool, np.bool_)) else v))
            for k, v in r._asdict().items()}


def run(case):
    k = case["kind"]
    if k == "pelt":
        y = arr(case["y"])
        algo = rpt.Pelt(model=case["model"], min_size=case["minSize"], jump=case["jump"])
        return {"bkps": [int(b) for b in algo.fit(y).predict(pen=case["pen"])]}
    if k == "binseg":
        y = arr(case["y"])
        algo = rpt.Binseg(model=case["model"], min_size=case["minSize"], jump=case["jump"]).fit(y)
        if case.get("nBkps") is not None:
            b = algo.predict(n_bkps=case["nBkps"])
        else:
            b = algo.predict(pen=case["pen"])
        return {"bkps": [int(x) for x in b]}
    if k == "rbf_cost":
        cost = rpt.costs.CostRbf().fit(arr(case["y"]))
        return {"gamma": float(cost.gamma), "err": [float(cost.error(a, b)) for a, b in case["segs"]]}
    if k == "stl":
        y = arr(case["y"])
        r = stl_fit(y, case["period"], case.get("kw", {}))
        return {"seasonal": r.seasonal.tolist(), "trend": r.trend.tolist(), "resid": r.resid.tolist(), "weights": r.weights.tolist()}
    if k == "mstl":
        y = arr(case["y"])
        r = MSTL(y, periods=tuple(case["periods"]), stl_kwargs=case.get("kw") or None).fit()
        seas = np.atleast_2d(np.asarray(r.seasonal).T)
        return {"seasonal": seas.tolist(), "trend": np.asarray(r.trend).tolist(), "resid": np.asarray(r.resid).tolist()}
    if k == "mstl_manual":
        y = arr(case["y"])
        s, t, e = mstl_manual(y, case["periods"], case["windows"], case["perPeriod"])
        return {"seasonal": s.tolist(), "trend": t.tolist(), "resid": e.tolist()}
    if k == "mk":
        y = arr(case["y"])
        out = {"original": mk_out(mk.original_test(y, alpha=case.get("alpha", 0.05)))}
        out["hamed_rao"] = mk_out(mk.hamed_rao_modification_test(y, alpha=case.get("alpha", 0.05), lag=case.get("lag")))
        s = mk.sens_slope(y)
        out["sens"] = {"slope": float(s.slope), "intercept": float(s.intercept)}
        return out
    if k == "norm":
        z = np.array(case["z"], dtype=float)
        p = np.array(case["p"], dtype=float)
        return {"cdf": norm.cdf(z).tolist(), "sf": norm.sf(z).tolist(), "ppf": norm.ppf(p).tolist()}
    raise ValueError(k)


def main():
    cases = json.load(open(sys.argv[1]))
    out = {"versions": {"ruptures": rpt.__version__, "statsmodels": statsmodels.__version__,
                        "pymannkendall": getattr(mk, "__version__", "?"), "numpy": np.__version__, "scipy": scipy.__version__},
           "results": []}
    for c in cases:
        t = time.perf_counter()
        r = run(c)
        r["ms"] = (time.perf_counter() - t) * 1000
        out["results"].append(r)
    # JSON has no NaN: write null instead
    open(sys.argv[2], "w").write(json.dumps(out).replace("NaN", "null"))


if __name__ == "__main__":
    main()
