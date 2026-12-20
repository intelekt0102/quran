"""
app.py - Quran recitation checker (web app with Gradio).

1. Choose a surah and the ayahs.
2. Record your recitation (or upload an audio file).
3. The speech model writes what it heard.
4. The app compares it with the Quran text, word by word, and shows mistakes.

It also has a small web API for other apps (for example a Quran web app):
    POST /api/check   form fields: audio (file), surah (number), ayah (number)
    GET  /api/health  wakes the server and loads the model

Run on your computer:   python app.py
Run on Hugging Face Spaces: upload these files (see README.md).
"""

import os
import shutil
import subprocess
import tempfile

import gradio as gr
import numpy as np
from fastapi import FastAPI, File, Form, UploadFile, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.concurrency import run_in_threadpool

from checker import align, to_html, summary, mistakes_table, CORRECT, CLOSE
from quran_text import load_quran, expected_words, surah_choices

# Speech model trained on Quran recitation (Apache-2.0 license).
# You can change it with the MODEL_ID setting (environment variable).
MODEL_ID = os.environ.get("MODEL_ID", "tarteel-ai/whisper-base-ar-quran")

QURAN = load_quran()
SURAH_LIST = surah_choices(QURAN)

_asr = None  # the model is loaded the first time it is needed


def get_asr():
    global _asr
    if _asr is None:
        import torch
        from transformers import pipeline
        device = 0 if torch.cuda.is_available() else -1
        print(f"Loading model {MODEL_ID} ...")
        _asr = pipeline("automatic-speech-recognition", model=MODEL_ID, device=device)
    return _asr


def load_audio(path: str) -> np.ndarray:
    """Read any audio file (wav, mp3, webm, m4a, ogg) as 16 kHz mono."""
    if shutil.which("ffmpeg"):
        cmd = ["ffmpeg", "-nostdin", "-loglevel", "error", "-i", path,
               "-f", "f32le", "-ac", "1", "-ar", "16000", "-"]
        out = subprocess.run(cmd, capture_output=True, check=True).stdout
        return np.frombuffer(out, dtype=np.float32).copy()
    import librosa  # fallback when ffmpeg is not installed
    audio, _ = librosa.load(path, sr=16000, mono=True)
    return audio


def transcribe(audio_path: str) -> str:
    audio = load_audio(audio_path)
    if audio.size < 16000 * 0.3:
        return ""
    asr = get_asr()
    out = asr(
        {"raw": audio, "sampling_rate": 16000},
        chunk_length_s=30,          # long recitations are cut in 30 s pieces
        batch_size=4,
        generate_kwargs={"language": "arabic", "task": "transcribe"},
    )
    return out["text"].strip()


def surah_number(choice: str) -> int:
    return int(choice.split(".")[0])


def update_ayah_range(choice):
    count = len(QURAN[surah_number(choice) - 1]["ayahs"])
    return (gr.update(maximum=count, value=1),
            gr.update(maximum=count, value=count))


def show_text(choice, start, end):
    n = surah_number(choice)
    start, end = int(start), int(end)
    if start > end:
        start, end = end, start
    words = expected_words(QURAN, n, start, end)
    text = " ".join(w for _, w in words)
    return f'<div dir="rtl" style="font-size:26px;line-height:2;">{text}</div>'


def check(choice, start, end, audio_path, stop_where_stopped):
    if not audio_path:
        raise gr.Error("Please record or upload your recitation first.")
    n = surah_number(choice)
    start, end = int(start), int(end)
    if start > end:
        start, end = end, start

    heard = transcribe(audio_path)
    expected = expected_words(QURAN, n, start, end)
    results = align(expected, heard, surah=n, start_ayah=start,
                    stop_where_reciter_stopped=stop_where_stopped)
    s = summary(results)

    report = (
        f"### Score: {s['score']}%\n"
        f"✅ Correct: {s['correct']} &nbsp; 🟡 Check: {s['close']} &nbsp; "
        f"❌ Wrong: {s['wrong']} &nbsp; ⏭️ Skipped: {s['missing']} &nbsp; "
        f"➕ Extra: {s['extra']}"
    )
    if s["not_reached"]:
        report += f" &nbsp; ⏸️ Not recited yet: {s['not_reached']}"
    return report, to_html(results), mistakes_table(results), heard


# ---------------------------------------------------------------------------
# Web API for other apps: check one ayah
# ---------------------------------------------------------------------------

# Is an "almost correct" word (yellow) still a pass? "1" = yes, "0" = no.
PASS_ALLOW_CLOSE = os.environ.get("PASS_ALLOW_CLOSE", "1") == "1"


def check_ayah(audio_path: str, surah: int, ayah: int) -> dict:
    if not 1 <= surah <= 114:
        raise ValueError("surah must be 1-114")
    count = len(QURAN[surah - 1]["ayahs"])
    if not 1 <= ayah <= count:
        raise ValueError(f"surah {surah} has {count} ayahs")
    heard = transcribe(audio_path)
    expected = expected_words(QURAN, surah, ayah, ayah)
    results = align(expected, heard, surah=surah, start_ayah=ayah,
                    stop_where_reciter_stopped=False)
    s = summary(results)
    ok = {CORRECT, CLOSE} if PASS_ALLOW_CLOSE else {CORRECT}
    passed = bool(heard) and all(r["status"] in ok for r in results)
    words = []
    position = 0
    for r in results:
        if r["expected"] is not None:
            position += 1
        words.append({"status": r["status"], "position": position,
                      "expected": r["expected"], "heard": r["heard"]})
    return {
        "surah": surah, "ayah": ayah, "passed": passed, "score": s["score"],
        "heard": heard,
        "counts": {k: s[k] for k in ("correct", "close", "wrong", "missing", "extra")},
        "words": words,
    }


api = FastAPI(title="Quran Recitation Checker API")
api.add_middleware(
    CORSMiddleware,
    # Put your app's address here to allow only it, e.g. "https://name.github.io"
    allow_origins=os.environ.get("ALLOWED_ORIGINS", "*").split(","),
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


@api.get("/api/health")
def health():
    get_asr()  # loads the model, so the first real check is faster
    return {"ok": True, "model": MODEL_ID}


@api.post("/api/check")
async def api_check(audio: UploadFile = File(...), surah: int = Form(...),
                    ayah: int = Form(...)):
    data = await audio.read()
    if not data:
        raise HTTPException(400, "empty audio")
    if len(data) > 15 * 1024 * 1024:
        raise HTTPException(413, "audio too big (max 15 MB)")
    suffix = os.path.splitext(audio.filename or "")[1] or ".webm"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp.write(data)
        path = tmp.name
    try:
        return await run_in_threadpool(check_ayah, path, surah, ayah)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except subprocess.CalledProcessError:
        raise HTTPException(400, "could not read this audio file")
    finally:
        os.remove(path)


LEGEND = """
**Colours:** <span style="color:#1a7f37">green = correct</span> ·
<span style="color:#9a6700;background:#fff8c5">yellow = almost, please check</span> ·
<span style="color:#cf222e;background:#ffebe9">red = mistake</span> ·
<span style="color:#cf222e;text-decoration:underline wavy">wavy = skipped</span> ·
<span style="color:#8250df;text-decoration:line-through">purple = extra word</span> ·
<span style="color:#8c959f">grey = not recited yet</span>.
Put the mouse on a word to see what you said.
"""

with gr.Blocks(title="Quran Recitation Checker") as demo:
    gr.Markdown("# 📖 Quran Recitation Checker\n"
                "Choose the ayahs, recite, then press **Check**. "
                "This is a learning helper, not a replacement for a teacher.")
    with gr.Row():
        surah = gr.Dropdown(SURAH_LIST, value=SURAH_LIST[0], label="Surah")
        first_count = len(QURAN[0]["ayahs"])
        start = gr.Number(value=1, minimum=1, maximum=first_count, precision=0, label="From ayah")
        end = gr.Number(value=first_count, minimum=1, maximum=first_count, precision=0, label="To ayah")
    ayah_text = gr.HTML(label="Text to recite")
    audio = gr.Audio(sources=["microphone", "upload"], type="filepath",
                     label="Your recitation")
    stop_where = gr.Checkbox(value=True,
                             label="I stopped early: don't count the ayahs I did not reach")
    btn = gr.Button("Check my recitation", variant="primary")

    report = gr.Markdown()
    result_html = gr.HTML()
    gr.Markdown(LEGEND)
    table = gr.Dataframe(headers=["Ayah", "Correct word", "You said", "Problem"],
                         label="Mistakes", interactive=False)
    with gr.Accordion("What the model heard", open=False):
        heard_box = gr.Textbox(show_label=False, rtl=True)

    surah.change(update_ayah_range, surah, [start, end]).then(
        show_text, [surah, start, end], ayah_text)
    start.change(show_text, [surah, start, end], ayah_text)
    end.change(show_text, [surah, start, end], ayah_text)
    demo.load(show_text, [surah, start, end], ayah_text)
    btn.click(check, [surah, start, end, audio, stop_where],
              [report, result_html, table, heard_box])

# The web page is at "/", the API at "/api/..."
app = gr.mount_gradio_app(api, demo, path="/")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=os.environ.get("GRADIO_SERVER_NAME", "0.0.0.0"),
                port=int(os.environ.get("GRADIO_SERVER_PORT", os.environ.get("PORT", 7860))))
