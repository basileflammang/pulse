"""HROS-AD reference run with the ORIGINAL libraries (pandas + statsmodels + scikit-learn), following
gireeshkbogu/AnomalyDetect scripts/hrosad_offline.py (MIT) step by step, minus plotting.

usage: python -I anomaly_hros.py <rows.csv> <out.csv>
  rows.csv: columns datetime,heartrate,steps   (already joined HR+steps rows, time ordered)
  out.csv : datetime,heartrate,steps,anomaly   (standardized features + EllipticEnvelope label)
Also prints sklearn version, location_, offset_ as JSON on stdout.
"""
import json
import sys

import pandas as pd
import sklearn
from sklearn.covariance import EllipticEnvelope
from sklearn.preprocessing import StandardScaler
from statsmodels.tsa.seasonal import seasonal_decompose

src, dst = sys.argv[1], sys.argv[2]
df1 = pd.read_csv(src)
df1 = df1.set_index("datetime")
df1.index.name = None
df1.index = pd.to_datetime(df1.index)
# HROS(): steps + 1, heartrate / steps
df1["steps"] = df1["steps"].apply(lambda x: x + 1)
df1["heartrate"] = df1["heartrate"] / df1["steps"]
# pre_processing(): rolling(400).mean(), resample 1H mean, dropna
df_nonas = df1.dropna()
df1_rom = df_nonas.rolling(400).mean()
df2 = df1_rom.resample("1h").mean()
df2 = df2.dropna()
# seasonality_correction(): additive decomposition with period 1 (freq=1 in statsmodels 0.11)
sdHR = df2[["heartrate"]]
sdSteps = df2[["steps"]]
a = seasonal_decompose(sdHR, model="additive", period=1)
b = seasonal_decompose(sdSteps, model="additive", period=1)
hr_d = pd.DataFrame(a.resid + a.trend)
hr_d = hr_d.rename(columns={hr_d.columns[0]: "heartrate"})
st_d = pd.DataFrame(b.resid + b.trend)
st_d = st_d.rename(columns={st_d.columns[0]: "steps"})
data = pd.concat([hr_d, st_d], axis=1)
data += 0.1
# standardization()
scaled = StandardScaler().fit_transform(data.values)
std = pd.DataFrame(scaled, index=data.index, columns=data.columns).fillna(0)
# anomaly_detection()
model = EllipticEnvelope(contamination=0.1, random_state=10, support_fraction=0.7)
model.fit(std)
std["anomaly"] = model.predict(std[["heartrate", "steps"]])
std.index.name = "datetime"
std.to_csv(dst)
print(json.dumps({"sklearn": sklearn.__version__, "n": len(std), "location": model.location_.tolist(),
                  "covariance": model.covariance_.tolist(), "offset": float(model.offset_),
                  "raw_location": model.raw_location_.tolist(), "n_anomalies": int((std["anomaly"] == -1).sum())}))
