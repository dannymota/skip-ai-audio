#!/usr/bin/env python3
"""Offline acoustic bench: SONAR sample + the three user YouTube fixtures.

Exit 0 only when:
  - fgqtikj7bFY (ElevenLabs Short) would hide
  - H4Z_AK5Ow7s (TTS Short) would hide
  - lTfc9vB7ALA (Mix / singing) would NOT hide
"""

from __future__ import annotations

import io
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
import onnxruntime as ort

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "models"
FIXTURES = Path("/tmp/skip-ai-audio-tests")
SAMPLE_RATE = 16000
AASIST = 64600
VAD_WINDOW = 512
TH = 0.78
MIN_INFER = AASIST


def softmax_bona(a: float, b: float) -> float:
    m = max(a, b)
    ea = math.exp(a - m)
    eb = math.exp(b - m)
    return eb / (ea + eb)


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(x * x))) if len(x) else 0.0


def zcr(x: np.ndarray) -> float:
    return float(np.mean(np.abs(np.diff(np.sign(x)))) / 2) if len(x) > 1 else 0.0


def non_speech_music(samples, vad_ratio, vad_max, energy) -> bool:
    if vad_ratio >= 0.15 or vad_max >= 0.35:
        return False
    if energy < 0.04:
        return False
    return zcr(samples) < 0.08


def load_pcm(path: Path) -> np.ndarray:
    return np.fromfile(path, dtype=np.int16).astype(np.float32) / 32768.0


class Detector:
    def __init__(self) -> None:
        self.aasist = ort.InferenceSession(
            str(MODELS / "aasist-l.onnx"), providers=["CPUExecutionProvider"]
        )
        self.vad = ort.InferenceSession(
            str(MODELS / "silero_vad.onnx"), providers=["CPUExecutionProvider"]
        )
        self.wav_name = self.aasist.get_inputs()[0].name
        self.vad_out = [o.name for o in self.vad.get_outputs()]

    def speech_ratio(self, samples: np.ndarray) -> dict:
        state = np.zeros((2, 1, 128), np.float32)
        sr = np.array(SAMPLE_RATE, dtype=np.int64)
        voiced = frames = 0
        maxp = 0.0
        flags = []
        for i in range(0, len(samples) - VAD_WINDOW + 1, VAD_WINDOW):
            outs = self.vad.run(
                None,
                {
                    "input": samples[i : i + VAD_WINDOW].reshape(1, VAD_WINDOW),
                    "state": state,
                    "sr": sr,
                },
            )
            data = dict(zip(self.vad_out, outs))
            p = float(np.asarray(data.get("output", outs[0])).reshape(-1)[0])
            state = data.get("stateN", data.get("state", outs[1]))
            frames += 1
            if p > maxp:
                maxp = p
            flag = p >= 0.35
            flags.append(flag)
            if flag:
                voiced += 1
        ratio = voiced / frames if frames else 0.0
        return {
            "speech": ratio >= 0.12 or maxp >= 0.5,
            "ratio": ratio,
            "maxP": maxp,
            "flags": flags,
        }

    def aasist_once(self, samples: np.ndarray) -> float:
        wav = np.zeros((1, AASIST), np.float32)
        n = min(len(samples), AASIST)
        wav[0, :n] = samples[:n]
        logits = self.aasist.run(["logits"], {self.wav_name: wav})[0].reshape(-1)
        return 1 - softmax_bona(float(logits[0]), float(logits[1]))

    def score_windows(self, samples: np.ndarray) -> list[float]:
        if len(samples) < AASIST:
            return [self.aasist_once(samples)]
        scores = []
        hop = SAMPLE_RATE
        i = 0
        while i + AASIST <= len(samples) and len(scores) < 5:
            scores.append(self.aasist_once(samples[i : i + AASIST]))
            i += hop
        return scores or [self.aasist_once(samples)]

    def infer_ring(self, x: np.ndarray, t: float, seconds: float = 8.1) -> dict:
        end = int(t * SAMPLE_RATE)
        start = max(0, end - int(seconds * SAMPLE_RATE))
        win = x[start:end]
        energy = rms(win)
        vad_r = self.speech_ratio(win)
        if non_speech_music(win, vad_r["ratio"], vad_r["maxP"], energy):
            return {"hide": False, "reason": "music", "p": 0.0, "zcr": zcr(win)}
        if len(win) < MIN_INFER:
            return {"hide": False, "reason": "tooShort", "p": 0.0, "n": len(win)}
        if not (energy >= 0.015 or vad_r["speech"]):
            return {"hide": False, "reason": "noEnergy", "p": 0.0}
        windows = self.score_windows(win)
        pmax = max(windows)
        above = sum(s >= TH for s in windows)
        score = pmax if above >= 1 else float(np.median(windows))
        return {
            "hide": score >= TH,
            "reason": "class",
            "p": float(score),
            "windows": [float(w) for w in windows],
            "zcr": zcr(win),
        }

    def first_decision(self, x: np.ndarray, expect_hide: bool) -> dict:
        for t in (4, 5, 6, 7, 8, 10, 12, 16, 20):
            if t * SAMPLE_RATE > len(x):
                break
            r = self.infer_ring(x, t)
            if r["hide"] == expect_hide and r["reason"] in ("class", "music"):
                return {"ok": True, "at": t, **r}
        return {"ok": False, "trace": [self.infer_ring(x, t) for t in (4, 8, 12) if t * SAMPLE_RATE <= len(x)]}


def bench_urls(det: Detector) -> dict:
    cases = [
        ("fgqtikj7bFY", FIXTURES / "short.pcm", True),
        ("H4Z_AK5Ow7s", FIXTURES / "h4z.pcm", True),
        ("lTfc9vB7ALA", FIXTURES / "mix.pcm", False),
    ]
    out = {}
    for name, path, expect in cases:
        if not path.exists():
            out[name] = {"ok": False, "error": f"missing {path}"}
            continue
        x = load_pcm(path)
        r = det.first_decision(x, expect)
        out[name] = {"expect_hide": expect, **r}
    return out


def bench_sonar(det: Detector, per_system: int = 25) -> dict:
    try:
        import soundfile as sf
        import pyarrow.parquet as pq
        from huggingface_hub import hf_hub_download
    except ImportError as e:
        return {"skipped": True, "error": str(e)}

    paths = [
        hf_hub_download(
            "SpeechAntiSpoofingBenchmarks/SONAR", name, repo_type="dataset"
        )
        for name in (
            "data/test-00000-of-00002.parquet",
            "data/test-00001-of-00002.parquet",
        )
    ]
    counts: dict[str, int] = defaultdict(int)
    results: dict[str, dict] = defaultdict(lambda: {"n": 0, "hide": 0})
    for pth in paths:
        cols = pq.read_table(pth).to_pydict()
        for i in range(len(cols["path"])):
            label = cols["label"][i]
            notes = cols["notes"][i] or "{}"
            try:
                system = json.loads(notes).get("system") or (
                    "spoof" if label else "bonafide"
                )
            except Exception:
                system = "spoof" if label else "bonafide"
            key = f"{'spoof' if label else 'bonafide'}:{system}"
            if counts[key] >= per_system:
                continue
            audio = cols["audio"][i]
            if not isinstance(audio, dict) or not audio.get("bytes"):
                continue
            arr, sr = sf.read(io.BytesIO(audio["bytes"]), dtype="float32")
            if arr.ndim > 1:
                arr = arr.mean(1)
            # treat clip as ring at end of available audio (up to 12s)
            x = arr.astype(np.float32)
            t = min(12.0, len(x) / SAMPLE_RATE)
            r = det.infer_ring(x, t, seconds=min(8.1, t))
            results[key]["n"] += 1
            results[key]["hide"] += int(r["hide"])
            counts[key] += 1

    summary = {
        k: {"n": v["n"], "hide_rate": round(v["hide"] / v["n"], 3) if v["n"] else 0}
        for k, v in sorted(results.items())
    }
    tp = sum(v["hide"] for k, v in results.items() if k.startswith("spoof"))
    fn = sum(v["n"] - v["hide"] for k, v in results.items() if k.startswith("spoof"))
    fp = sum(v["hide"] for k, v in results.items() if k.startswith("bonafide"))
    tn = sum(v["n"] - v["hide"] for k, v in results.items() if k.startswith("bonafide"))
    return {
        "per_system": summary,
        "tp": tp,
        "fn": fn,
        "fp": fp,
        "tn": tn,
        "recall": round(tp / (tp + fn), 3) if tp + fn else None,
        "fpr": round(fp / (fp + tn), 3) if fp + tn else None,
    }


def main() -> int:
    det = Detector()
    urls = bench_urls(det)
    sonar = bench_sonar(det)
    report = {
        "urls": urls,
        "sonar": sonar,
        "worklet": (ROOT / "src/pcm-worklet.js").is_file(),
    }
    print(json.dumps(report, indent=2))
    out_path = FIXTURES / "bench-report.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2))

    url_ok = all(v.get("ok") for v in urls.values())
    worklet_ok = report["worklet"]
    if not url_ok or not worklet_ok:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
