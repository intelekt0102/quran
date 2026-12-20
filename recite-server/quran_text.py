"""
quran_text.py - get the Quran text (with surah and ayah numbers).

The first time, it downloads the full Quran from the free AlQuran Cloud API
(edition "quran-simple" from Tanzil) and saves it in quran.json.
After that it reads quran.json, so no internet is needed.

You can also put your own quran.json next to this file (same format).
"""

import json
import os
import urllib.request

from checker import normalize, similarity, BISMILLAH

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE_FILE = os.path.join(HERE, "quran.json")
EDITION = os.environ.get("QURAN_EDITION", "quran-simple")
API_URL = f"https://api.alquran.cloud/v1/quran/{EDITION}"


def _download():
    print(f"Downloading Quran text from {API_URL} ...")
    req = urllib.request.Request(API_URL, headers={"User-Agent": "quran-checker"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = json.load(resp)["data"]
    surahs = []
    for s in data["surahs"]:
        surahs.append({
            "number": s["number"],
            "name": s["name"],
            "english_name": s["englishName"],
            "ayahs": [a["text"] for a in s["ayahs"]],
        })
    with open(CACHE_FILE, "w", encoding="utf-8") as f:
        json.dump({"edition": EDITION, "surahs": surahs}, f, ensure_ascii=False)
    print("Saved", CACHE_FILE)
    return surahs


def load_quran():
    """Returns a list of 114 surahs: {number, name, english_name, ayahs: [text, ...]}"""
    if os.path.exists(CACHE_FILE):
        with open(CACHE_FILE, encoding="utf-8") as f:
            return json.load(f)["surahs"]
    return _download()


def _remove_bismillah(surah_number: int, ayah_number: int, text: str) -> str:
    """Some editions put the bismillah at the start of ayah 1 of every surah.
    It is not part of the ayah (except Al-Fatiha), so remove it."""
    if surah_number in (1, 9) or ayah_number != 1:
        return text
    parts = text.split()
    if len(parts) > 4 and all(similarity(normalize(w), b) == 1.0
                              for w, b in zip(parts[:4], BISMILLAH)):
        return " ".join(parts[4:])
    return text


def expected_words(quran, surah_number: int, start_ayah: int, end_ayah: int):
    """List of (ayah_number, word) for the chosen ayahs."""
    surah = quran[surah_number - 1]
    end_ayah = min(end_ayah, len(surah["ayahs"]))
    out = []
    for n in range(start_ayah, end_ayah + 1):
        text = _remove_bismillah(surah_number, n, surah["ayahs"][n - 1])
        out.extend((n, w) for w in text.split())
    return out


def surah_choices(quran):
    return [f'{s["number"]}. {s["english_name"]} - {s["name"]}' for s in quran]
