# -*- coding: utf-8 -*-
"""本地TTS语音台（纯ZipVoice版）：任务号+轮询架构，全HTTP请求<1秒"""
import json, time, threading, base64, uuid, io, webbrowser, traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parents[1]   # = trae 目录（app 的上一级），文件夹整体移动自适应
APP = ROOT / "app"
OUT = APP / "outputs"
OUT.mkdir(exist_ok=True)
PORT = 8488

MANIFEST_PATH = APP / "voices.json"
DEFAULT_VOICES = {
    "太乙真人": {"wav": str(ROOT / "stdref/basic_ref_zh.wav"),
               "text": "对这就是我万人景仰的太乙真人", "tag": "男声 · 神仙腔调 · 6.8s"},
    "商界精英": {"wav": str(ROOT / "zipvoice/sherpa-onnx-zipvoice-distill-int8-zh-en-emilia/test_wavs/leijun-1.wav"),
               "text": "那还是三十六年前, 一九八七年. 我呢考上了武汉大学的计算机系.", "tag": "男声 · 商业访谈 · 6.1s"},
    "沉稳男声": {"wav": str(ROOT / "stdref/cross_lingual_prompt.wav"),
               "text": "在那之后完全收购那家公司因此保持管理层的一致性利益与即将加入家族的资产保持一致这就是我们有时不买下全部的原因", "tag": "男声 · 商务旁白 · 13.7s"},
    "元气女声": {"wav": str(ROOT / "stdref/zero_shot_prompt.wav"),
               "text": "希望你以后能够做的比我还好哟", "tag": "女声 · 清亮元气 · 3.5s"},
}
if MANIFEST_PATH.exists():
    VOICES = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
else:
    VOICES = DEFAULT_VOICES
MANIFEST_PATH.write_text(json.dumps(VOICES, ensure_ascii=False, indent=1), encoding="utf-8")

LOCK = threading.Lock()
MODEL = {"tts": None}
JOBS = {}
ASR = {"model": None}


def _load_model():
    if MODEL["tts"] is not None:
        return
    import sherpa_onnx
    D = str(ROOT / "zipvoice/sherpa-onnx-zipvoice-distill-int8-zh-en-emilia")
    cfg = sherpa_onnx.OfflineTtsConfig(
        model=sherpa_onnx.OfflineTtsModelConfig(
            zipvoice=sherpa_onnx.OfflineTtsZipvoiceModelConfig(
                tokens=D + r"\tokens.txt", encoder=D + r"\encoder.int8.onnx",
                decoder=D + r"\decoder.int8.onnx", vocoder=D + r"\vocos_24khz.onnx",
                data_dir=D + r"\espeak-ng-data", lexicon=D + r"\lexicon.txt"),
            num_threads=4, provider="cpu"),
        max_num_sentences=1)
    MODEL["tts"] = sherpa_onnx.OfflineTts(cfg)


def _get_asr():
    if ASR["model"] is None:
        import sherpa_onnx
        M = str(ROOT / "asr/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17")
        ASR["model"] = sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=M + r"\model.int8.onnx", tokens=M + r"\tokens.txt",
            num_threads=2, use_itn=False)
    return ASR["model"]


def _decode_audio_bytes(data: bytes):
    import av
    container = av.open(io.BytesIO(data))
    stream = container.streams.audio[0]
    frames = [p.to_ndarray().flatten() for p in container.decode(stream)]
    x = np.concatenate(frames).astype(np.float32)
    if stream.channels > 1:
        x = x.reshape(-1, stream.channels).mean(axis=1)
    return x, int(stream.rate)


def _job_worker(job_id, kind, payload):
    job = JOBS[job_id]
    try:
        with LOCK:
            if kind == "tts":
                text, voice = payload["text"].strip(), payload["voice"]
                speed, steps = float(payload.get("speed", 1.0)), int(payload.get("steps", 4))
                job["stage"] = "加载模型（首次需5~10秒）…"
                _load_model()
                job["stage"] = f"合成中（{steps}步）…"
                meta = VOICES[voice]
                t0 = time.time()
                wavp = Path(meta["wav"])
                if not wavp.is_absolute():
                    wavp = ROOT / wavp
                s, sr = sf.read(str(wavp), dtype="float32")
                if s.ndim > 1:
                    s = s.mean(axis=1)
                a = MODEL["tts"].generate(text, prompt_text=meta["text"],
                    prompt_samples=s, sample_rate=sr, speed=speed, num_steps=steps)
                gen = time.time() - t0
                samples = np.asarray(a.samples, dtype=np.float32)
                rate = a.sample_rate
                dur = len(samples) / rate
                fid = "tts_" + uuid.uuid4().hex[:10] + ".wav"
                sf.write(str(OUT / fid), samples, rate)
                job.update(status="done", result={"ok": 1, "url": "/audio/" + fid,
                    "dur": round(dur, 2), "gen": round(gen, 1), "rtf": round(gen / dur, 2)})
            else:  # upload
                job["stage"] = "解码音频…"
                name = "".join(ch for ch in payload.get("name", "") if ch.isalnum())[:16] \
                    or "voice_" + uuid.uuid4().hex[:4]
                disp = payload.get("name", "") or name
                data = base64.b64decode(payload["b64"])
                x, sr = _decode_audio_bytes(data)
                if len(x) / sr < 1.0:
                    raise ValueError("音频太短（至少1秒）")
                if len(x) / sr > 30.0:
                    x = x[: int(30.0 * sr)]
                text = payload.get("text", "").strip()
                if not text:
                    job["stage"] = "语音识别转写中…"
                    rec = _get_asr()
                    st = rec.create_stream()
                    st.accept_waveform(sr, x)
                    rec.decode_streams([st])
                    text = st.result.text.strip()
                    if not text:
                        raise ValueError("无法从音频识别出文本，请手动填写参考文本")
                src = ROOT / f"custom_{name}.wav"
                sf.write(str(src), x, sr)
                VOICES[disp] = {"wav": str(src), "text": text}
                MANIFEST_PATH.write_text(json.dumps(VOICES, ensure_ascii=False, indent=1),
                                         encoding="utf-8")
                job.update(status="done", result={"ok": 1, "voice": disp,
                    "msg": f"音色[{disp}]已添加，即刻可用", "asr_text": text})
    except Exception as e:
        traceback.print_exc()
        job.update(status="error", result={"ok": 0, "msg": f"{type(e).__name__}: {e}"})


def _start_job(kind, payload):
    jid = uuid.uuid4().hex[:10]
    JOBS[jid] = {"status": "running", "stage": "排队中…", "result": None, "t0": time.time()}
    threading.Thread(target=_job_worker, args=(jid, kind, payload), daemon=True).start()
    return jid


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        try:
            if self.path in ("/", "/index.html"):
                body = (APP / "index.html").read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            elif self.path == "/api/voices":
                self._json({"voices": [{"name": k, "tag": v.get("tag", "")}
                                       for k, v in VOICES.items()],
                            "loaded": MODEL["tts"] is not None})
            elif self.path.startswith("/api/job"):
                jid = self.path.split("id=")[-1]
                job = JOBS.get(jid)
                if job is None:
                    self._json({"status": "unknown"}, 404)
                    return
                self._json({"status": job["status"], "stage": job.get("stage", ""),
                            "elapsed": round(time.time() - job["t0"], 1),
                            "result": job.get("result")})
            elif self.path.startswith("/audio/"):
                f = OUT / self.path.split("/")[-1]
                if not f.exists() or f.suffix != ".wav":
                    self._json({"ok": 0, "msg": "not found"}, 404)
                    return
                body = f.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Content-Disposition", f'attachment; filename="{f.name}"')
                self.end_headers()
                self.wfile.write(body)
            else:
                self._json({"ok": 0}, 404)
        except Exception as e:
            try:
                self._json({"ok": 0, "msg": f"{type(e).__name__}: {e}"}, 500)
            except Exception:
                pass

    def do_POST(self):
        try:
            n = int(self.headers.get("Content-Length", 0))
            payload = json.loads(self.rfile.read(n).decode("utf-8"))
            if self.path == "/api/tts":
                if payload.get("voice") not in VOICES:
                    self._json({"ok": 0, "msg": "未知音色"}, 400)
                    return
                if not payload.get("text", "").strip():
                    self._json({"ok": 0, "msg": "文本为空"}, 400)
                    return
                self._json({"ok": 1, "job": _start_job("tts", payload)})
            elif self.path == "/api/upload":
                self._json({"ok": 1, "job": _start_job("upload", payload)})
            else:
                self._json({"ok": 0}, 404)
        except Exception as e:
            traceback.print_exc()
            self._json({"ok": 0, "msg": f"{type(e).__name__}: {e}"}, 500)


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"TTS语音台(ZipVoice): http://127.0.0.1:{PORT}", flush=True)
    threading.Timer(0.8, lambda: webbrowser.open(f"http://127.0.0.1:{PORT}")).start()
    server.serve_forever()
