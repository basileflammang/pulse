"""tools/validate/sleep.py - runs the ORIGINAL Python implementations on inputs
written by tools/validate/sleep.mjs and writes their outputs as JSON.
  * yasa (pip install yasa): Hypnogram.sleep_statistics(), Hypnogram.transition_matrix()
  * pyActigraphy (git clone of ghammad/pyActigraphy master): the module file
    pyActigraphy/sleep/scoring/sri.py is loaded directly (the PyPI 1.0 wheel no
    longer imports on numpy >= 1.24 because of np.float in unrelated modules)
  * mengelhard/sri (git clone): sri_from_csv.calculate_sri(), calculate_midpoint()
Usage: python -I sleep.py <workdir> <MENGELHARD_DIR> <PYACTIGRAPHY_DIR>
"""
import json
import sys
import warnings

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")
wd, mdir, pyadir = sys.argv[1], sys.argv[2], sys.argv[3]
sys.path.insert(0, mdir)
import importlib.util  # noqa: E402

import sri_from_csv as meng  # noqa: E402
import yasa  # noqa: E402

_spec = importlib.util.spec_from_file_location("pya_sri", f"{pyadir}/pyActigraphy/sleep/scoring/sri.py")
_pya = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_pya)
pya_sri = _pya.sri

out = {"versions": {"yasa": yasa.__version__, "pandas": pd.__version__, "numpy": np.__version__}}

# ---- YASA -----------------------------------------------------------------
hyps = json.load(open(f"{wd}/hypnograms.json"))
ys = []
for h in hyps:
    labels = h["labels"]
    n_st = 4 if any(x in ("LIGHT", "DEEP", "REM") for x in labels) else 2
    hyp = yasa.Hypnogram(labels, n_stages=n_st, freq="30s")
    st = {k: (None if (v is None or (isinstance(v, float) and np.isnan(v))) else float(v)) for k, v in hyp.sleep_statistics().items()}
    counts, probs = hyp.transition_matrix()
    ys.append({"id": h["id"], "stats": st, "tm_stages": [str(c) for c in counts.index],
               "tm_counts": counts.values.tolist(),
               "tm_probs": [[None if np.isnan(x) else float(x) for x in row] for row in probs.values]})
out["yasa"] = ys

# ---- SRI (complete-data cases only: the originals do not skip NaN pairs) ----
sr = []
for case in json.load(open(f"{wd}/sri_complete_cases.json")):
    d = pd.read_csv(f"{wd}/sri_{case}.csv")
    arr = d["sleep"].to_numpy(dtype=float)
    epd = 1440
    nd = len(arr) // epd
    arr = arr[: nd * epd]
    m_sri = float(meng.calculate_sri(arr, epochs_per_day=epd))
    m_mid = float(meng.calculate_midpoint(arr, epochs_per_day=epd))
    idx = pd.date_range(d["time"].iloc[0], periods=len(arr), freq="1min")
    s = pd.Series(arr, index=idx)
    try:
        p_sri = float(pya_sri(s))
    except Exception as e:  # pandas API drift in pyActigraphy
        p_sri = None
        out.setdefault("errors", []).append(f"pyActigraphy {case}: {e!r}")
    sr.append({"case": case, "mengelhard_sri": m_sri, "mengelhard_mid_epoch": m_mid, "pyactigraphy_sri": p_sri, "days": nd})
out["sri"] = sr
json.dump(out, open(f"{wd}/out_py.json", "w"))
print("python done")
