---
title: Quran Recitation Checker
emoji: 📖
colorFrom: green
colorTo: yellow
sdk: gradio
sdk_version: 6.34.0
app_file: app.py
pinned: false
license: apache-2.0
---

# Quran Recitation Checker

You choose a surah and ayahs. You recite. The app shows which words were
correct and which were wrong, skipped or extra.

This is a learning helper. It does not replace a Quran teacher.
It checks the **words**, not tajweed (madd, ghunnah and so on).

## How it works

1. The speech model `tarteel-ai/whisper-base-ar-quran` (Whisper, trained on
   Quran recitation, Apache-2.0 license) writes down what you said.
2. The Quran text comes from the free AlQuran Cloud API (Tanzil "quran-simple"
   text). It is downloaded the first time and saved as `quran.json`.
3. Both texts are cleaned (no harakat, same letters for أ إ آ ٱ → ا, ة → ه, ى → ي).
4. The words are matched one by one, and mistakes are coloured.

## Files

| File | What it does |
|---|---|
| `app.py` | The web page (Gradio) and the speech model |
| `checker.py` | Cleans the text, matches the words, makes the coloured result |
| `quran_text.py` | Downloads and reads the Quran text |
| `test_checker.py` | Tests for `checker.py` |
| `requirements.txt` | Python libraries |
| `packages.txt` | System program (ffmpeg) for Hugging Face Spaces |

`checker.py` uses only normal Python, so you can copy it into another app.

## Put it online for free (Hugging Face Spaces)

1. Go to huggingface.co and sign in (or make a free account).
2. Click your picture → **New Space**.
3. Space name: for example `quran-checker`. SDK: **Gradio**.
   Hardware: **CPU basic (free)**. Click **Create Space**.
4. Open the **Files** tab → **Add file** → **Upload files**.
5. Upload all the files from this folder: `app.py`, `checker.py`,
   `quran_text.py`, `requirements.txt`, `packages.txt`, `README.md`.
   Click **Commit**.
6. Wait. The Space shows "Building", then "Running". The first time takes
   a few minutes.
7. Open the **App** tab. Allow the microphone, recite, press **Check**.

The first check is slow because the model downloads (about 300 MB).
After that it is faster.

## Run it on your computer

You need Python 3.10 or newer and ffmpeg.

```bash
cd quran-checker
python -m venv venv
venv\Scripts\activate          # Windows
# source venv/bin/activate     # Mac / Linux
pip install -r requirements.txt
python app.py
```

Open the address it prints (usually http://127.0.0.1:7860).

Run the tests:

```bash
python test_checker.py
```

## Web API (for other apps)

The same Space also has a small API, so another web app can check one ayah:

- `GET /api/health` wakes the server and loads the model.
- `POST /api/check` with form fields `audio` (a file: webm, m4a, wav, mp3),
  `surah` and `ayah`. It answers with JSON:
  `{"passed": true, "score": 100, "heard": "...", "counts": {...}, "words": [...]}`.

Settings (in Spaces: **Settings → Variables**):

- `PASS_ALLOW_CLOSE`: `1` (default) counts "almost correct" words as a pass, `0` is stricter.
- `ALLOWED_ORIGINS`: which websites may call the API, for example
  `https://yourname.github.io`. Default `*` (any website).

## Change the model

The model is set at the top of `app.py`. You can also set the `MODEL_ID`
variable (in Spaces: **Settings → Variables**). Any Whisper model for Quran
from Hugging Face should work, for example a bigger one if you have a GPU.

Note: the `tarteel-ai/whisper-base-ar-quran` page says it is an older model
and not the one inside the Tarteel app. It is small and free, so it is a good
start. A bigger model will make fewer mistakes but needs more power.

## Colours

- Green: correct
- Yellow: almost correct, please check
- Red: wrong word
- Wavy line: you skipped this word
- Purple, crossed out: extra word you said
- Grey: you did not reach this word yet (if "I stopped early" is ticked)

## Ideas for later

- Tajweed feedback: look at the `HisnLabs/tajweed-v2` model.
- Save each user's progress.
- Choose the ayah automatically from what you recite.
