"""Congestion predictors. The engine only needs `predict(X) -> (n_links, 3) probabilities`
for [Low, Medium, High]. HeuristicPredictor is a stand-in until the trained ML model exists."""
from __future__ import annotations
import numpy as np

FEATURES = ["load_ratio", "utilization", "queue_len", "latency_ms",
            "packet_loss", "available_bw", "load_delta", "capacity"]
CLASSES = ["Low", "Medium", "High"]


class HeuristicPredictor:
    name = "heuristic"

    def predict(self, X: np.ndarray) -> np.ndarray:
        load, queue, delta = X[:, 0], X[:, 2], X[:, 6]
        proj = load + 3.0 * np.maximum(delta, 0) + queue / 600.0
        high = np.clip((proj - 0.85) / 0.25, 0, 1)
        med = np.clip((proj - 0.60) / 0.25, 0, 1) * (1 - high)
        return np.stack([1 - high - med, med, high], axis=1)


class SklearnPredictor:
    """Wraps a trained scikit-learn classifier saved with joblib (built in the ML phase)."""

    def __init__(self, path: str):
        import joblib
        bundle = joblib.load(path)
        self.model = bundle["model"]
        self.name = bundle.get("name", "ml-model")

    def predict(self, X: np.ndarray) -> np.ndarray:
        raw = self.model.predict_proba(X)
        out = np.zeros((len(X), 3))
        for col, cls in enumerate(self.model.classes_):
            out[:, int(cls)] = raw[:, col]
        return out


def load_predictor(path: str | None = None):
    if path:
        return SklearnPredictor(path)
    return HeuristicPredictor()
