"""Train and compare  the six models
Random Forest, SVM, Decision Tree, Gradient Boosting, XGBoost, Artificial Neural Network.
    python -m simulator.generate_dataset
    python -m ml.train

Split 70/15/15 (Sec 3.5) done BY RUN, so test data contains whole runs the model never saw
(a random row split would leak neighbouring seconds). Min-max normalisation (Eq 3.4) is inside each model."""
from __future__ import annotations
import json, os, time, warnings
import joblib, numpy as np, pandas as pd
from sklearn.ensemble import RandomForestClassifier, GradientBoostingClassifier
from sklearn.metrics import accuracy_score, precision_recall_fscore_support, confusion_matrix
from sklearn.neural_network import MLPClassifier
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import MinMaxScaler
from sklearn.svm import SVC
from sklearn.tree import DecisionTreeClassifier
from xgboost import XGBClassifier
from simulator.predictor import FEATURES, CLASSES

warnings.filterwarnings("ignore")
DATA, OUT = "data/traffic_dataset.csv", "models"
SUBSAMPLE = {"SVM": 15000, "Gradient Boosting": 60000}   # these two scale poorly with rows


def candidates():
    mm = MinMaxScaler
    return {
        "Decision Tree": make_pipeline(mm(), DecisionTreeClassifier(max_depth=12, class_weight="balanced", random_state=0)),
        "Random Forest": make_pipeline(mm(), RandomForestClassifier(n_estimators=80, max_depth=14, min_samples_leaf=3, class_weight="balanced", n_jobs=-1, random_state=0)),
        "Gradient Boosting": make_pipeline(mm(), GradientBoostingClassifier(n_estimators=80, max_depth=4, random_state=0)),
        "XGBoost": make_pipeline(mm(), XGBClassifier(n_estimators=150, max_depth=6, learning_rate=0.1, n_jobs=-1, random_state=0)),
        "Artificial Neural Network (ANN)": make_pipeline(mm(), MLPClassifier((32, 16), max_iter=60, early_stopping=True, random_state=0)),
        "SVM": make_pipeline(mm(), SVC(C=3, probability=True, class_weight="balanced", random_state=0)),
    }


def split_by_run(df):
    keys = ["demand_source", "scenario", "seed", "mode"]
    runs = df[keys].drop_duplicates().sample(frac=1, random_state=1).reset_index(drop=True)
    n = len(runs); a, b = int(.70 * n), int(.85 * n)
    tag = {tuple(r[k] for k in keys): ("train" if i < a else "val" if i < b else "test") for i, r in runs.iterrows()}
    part = np.array([tag[k] for k in zip(*(df[c] for c in keys))])
    return df[part == "train"], df[part == "val"], df[part == "test"]


def score(y, p):
    pr, rc, f1, _ = precision_recall_fscore_support(y, p, average="macro", zero_division=0)
    return {"accuracy": accuracy_score(y, p), "precision": pr, "recall": rc, "f1": f1}


def main():
    df = pd.read_csv(DATA)
    tr, va, te = split_by_run(df)
    print(f"rows  train {len(tr):,}  val {len(va):,}  test {len(te):,}   sources: {sorted(df.demand_source.unique())}")
    X = lambda d: d[FEATURES].to_numpy()
    y = lambda d: d["label_future"].to_numpy()
    base = score(y(te), te["label_now"].to_numpy())
    results = [{"model": "Reference only: 'stays the same' (not a model)", **base, "val_f1": None, "pred_latency_ms": 0.0, "train_s": 0.0}]
    fitted = {}
    for name, model in candidates().items():
        Xt, yt = X(tr), y(tr)
        if name in SUBSAMPLE and len(Xt) > SUBSAMPLE[name]:
            idx = np.random.default_rng(0).choice(len(Xt), SUBSAMPLE[name], replace=False)
            Xt, yt = Xt[idx], yt[idx]
        t0 = time.time(); model.fit(Xt, yt); fit_s = time.time() - t0
        vf1 = score(y(va), model.predict(X(va)))["f1"]
        t0 = time.perf_counter()
        for row in X(te)[:300]:                       # Eq 3.9: one request at a time
            model.predict_proba(row.reshape(1, -1))
        lat = (time.perf_counter() - t0) / 300 * 1000
        s = score(y(te), model.predict(X(te)))
        results.append({"model": name, **s, "val_f1": vf1, "pred_latency_ms": lat, "train_s": fit_s})
        fitted[name] = model
        print(f"{name:34} val F1 {vf1:.3f}  test F1 {s['f1']:.3f}  latency {lat:.2f} ms  ({fit_s:.0f}s)", flush=True)
    ok = [r for r in results[1:] if r["pred_latency_ms"] <= 20]       # must be fast enough for per-second routing
    best = max(ok, key=lambda r: r["val_f1"])["model"]
    model = fitted[best]
    per_source = {}
    for src, d in te.groupby("demand_source"):
        per_source[src] = {**score(y(d), model.predict(X(d))), "reference_f1": score(y(d), d["label_now"].to_numpy())["f1"], "rows": len(d)}
    cm = confusion_matrix(y(te), model.predict(X(te)), labels=[0, 1, 2])
    os.makedirs(OUT, exist_ok=True)
    joblib.dump({"model": model, "name": best, "features": FEATURES, "classes": CLASSES}, f"{OUT}/smartnet_model.joblib")
    json.dump({"best": best, "results": results, "per_source_test": per_source, "confusion_matrix": cm.tolist(),
               "classes": CLASSES, "rows": {"train": len(tr), "val": len(va), "test": len(te)},
               "sources": sorted(df.demand_source.unique())}, open(f"{OUT}/metrics.json", "w"), indent=2)
    pd.DataFrame(results).round(4).to_csv(f"{OUT}/model_comparison.csv", index=False)
    print(f"\nBEST: {best}  -> {OUT}/smartnet_model.joblib\nper-source test F1:")
    for k, v in per_source.items():
        print(f"  {k:40} model {v['f1']:.3f}   'stays the same' {v['reference_f1']:.3f}   ({v['rows']:,} rows)")
    print("confusion matrix (rows = actual, cols = predicted; Low/Med/High):\n", cm)


if __name__ == "__main__":
    main()
