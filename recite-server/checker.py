"""
checker.py - compare what the reciter said with the real Quran text.

No heavy libraries here (only the Python standard library),
so you can test it or reuse it in another app.

Main functions:
    normalize(text)                  -> clean Arabic text (no harakat, same letters)
    align(expected_words, heard_text) -> list of results, one per word
    to_html(results)                 -> coloured HTML to show the result
"""

import re
import html
from difflib import SequenceMatcher

# ---------------------------------------------------------------------------
# 1. Normalization
# ---------------------------------------------------------------------------

# Harakat, tanween, shadda, sukun, Quran pause/sajda marks, tatweel
_DIACRITICS = re.compile(
    "[\u0610-\u061A\u064B-\u065F\u06D6-\u06ED\u0640]"
)
_LETTER_MAP = str.maketrans({
    "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ٲ": "ا", "ٳ": "ا",
    "ى": "ي", "ی": "ي", "ئ": "ي",
    "ؤ": "و",
    "ة": "ه",
    "ك": "ك", "ک": "ك",
    "ء": "",   # drop stand-alone hamza (written in different ways)
    "\u0670": "ا",  # small (dagger) alef -> normal alef: مَٰلِكِ = مالك
})
# Anything that is not an Arabic letter or a space
_NON_ARABIC = re.compile("[^\u0621-\u064A ]")


def normalize(text: str) -> str:
    """Remove harakat and unify letters so small spelling differences do not count."""
    text = _DIACRITICS.sub("", text)
    text = text.translate(_LETTER_MAP)
    text = _NON_ARABIC.sub(" ", text)
    return re.sub(r"\s+", " ", text).strip()


def words(text: str) -> list:
    return normalize(text).split()


BISMILLAH = words("بسم الله الرحمن الرحيم")
ISTIADHA = words("أعوذ بالله من الشيطان الرجيم")


def strip_opening(heard_words: list, surah: int, start_ayah: int) -> list:
    """Remove isti'adha and bismillah if the reciter said them before the surah
    (they are not part of the ayahs, except in Al-Fatiha)."""
    changed = True
    while changed:
        changed = False
        for opening in (ISTIADHA, BISMILLAH):
            if surah == 1 and start_ayah == 1 and opening is BISMILLAH:
                continue  # in Al-Fatiha the bismillah is ayah 1
            n = len(opening)
            if len(heard_words) >= n and _similar_seq(heard_words[:n], opening) >= 0.8:
                heard_words = heard_words[n:]
                changed = True
    return heard_words


def _similar_seq(a: list, b: list) -> float:
    return SequenceMatcher(None, " ".join(a), " ".join(b)).ratio()


# ---------------------------------------------------------------------------
# 2. Word-by-word alignment
# ---------------------------------------------------------------------------

CORRECT = "correct"      # same word
CLOSE = "close"          # almost the same - maybe a small mistake, please check
WRONG = "wrong"          # a different word was said
MISSING = "missing"      # this word was not said
EXTRA = "extra"          # a word was said that is not in the ayah
NOT_REACHED = "not_reached"  # recitation stopped before this word

CLOSE_LIMIT = 0.75  # similarity >= this is "close", below is "wrong"
JOIN_LIMIT = 0.9    # two words joined must be this similar to count as one


def skeleton(word: str) -> str:
    """Word without alef inside it. The Quran script often writes a long 'a'
    as a small alef or leaves it out (الرحمن / الرحمان, العلمين / العالمين),
    so these spellings count as the same word."""
    return word[:1] + word[1:].replace("ا", "")


def similarity(a: str, b: str) -> float:
    if a == b or skeleton(a) == skeleton(b):
        return 1.0
    return SequenceMatcher(None, a, b).ratio()


def _sub_cost(sim: float) -> float:
    # 0 for an exact match, small for a close word.
    # A wrong word costs 1.2: more than a skipped or extra word (1.0),
    # so the alignment does not shift and call many words "wrong".
    return 1.0 - sim if sim >= CLOSE_LIMIT else 1.2


def align(expected: list, heard_text: str, surah: int = 0, start_ayah: int = 1,
          stop_where_reciter_stopped: bool = True) -> list:
    """
    expected: list of (ayah_number, word_with_harakat) for the chosen ayahs
    heard_text: text from the speech model
    Returns a list of dicts:
        {"status", "ayah", "expected" (display word or None), "heard" (or None), "similarity"}
    """
    exp_norm = [normalize(w) for _, w in expected]
    heard = strip_opening(words(heard_text), surah, start_ayah)

    n, m = len(exp_norm), len(heard)
    INF = float("inf")
    # cost[i][j] = best cost to align exp[:i] with heard[:j]
    cost = [[INF] * (m + 1) for _ in range(n + 1)]
    back = [[None] * (m + 1) for _ in range(n + 1)]
    cost[0][0] = 0.0
    for i in range(n + 1):
        for j in range(m + 1):
            c = cost[i][j]
            if c == INF:
                continue
            # word said (match or substitution)
            if i < n and j < m:
                s = similarity(exp_norm[i], heard[j])
                _relax(cost, back, i + 1, j + 1, c + _sub_cost(s), ("sub", s))
            # expected word missing
            if i < n:
                _relax(cost, back, i + 1, j, c + 1.0, ("del",))
            # extra word said
            if j < m:
                _relax(cost, back, i, j + 1, c + 1.0, ("ins",))
            # two written words said/heard as one (e.g. "يا أيها" -> "ياايها")
            if i + 1 < n and j < m:
                s = similarity(exp_norm[i] + exp_norm[i + 1], heard[j])
                if s >= JOIN_LIMIT:
                    _relax(cost, back, i + 2, j + 1, c + _sub_cost(s), ("merge", s))
            # one written word heard as two
            if i < n and j + 1 < m:
                s = similarity(exp_norm[i], heard[j] + heard[j + 1])
                if s >= JOIN_LIMIT:
                    _relax(cost, back, i + 1, j + 2, c + _sub_cost(s), ("split", s))

    # walk back
    ops = []
    i, j = n, m
    while i > 0 or j > 0:
        op = back[i][j]
        kind = op[0]
        if kind == "sub":
            ops.append(("sub", i - 1, j - 1, op[1])); i, j = i - 1, j - 1
        elif kind == "del":
            ops.append(("del", i - 1, None, 0.0)); i -= 1
        elif kind == "ins":
            ops.append(("ins", None, j - 1, 0.0)); j -= 1
        elif kind == "merge":
            ops.append(("sub", i - 1, j - 1, op[1]))
            ops.append(("sub", i - 2, j - 1, op[1])); i, j = i - 2, j - 1
        elif kind == "split":
            ops.append(("split", i - 1, (j - 2, j - 1), op[1])); i, j = i - 1, j - 2
    ops.reverse()

    results = []
    for kind, ei, hj, sim in ops:
        if kind == "del":
            results.append(_res(MISSING, expected[ei], None, 0.0))
        elif kind == "ins":
            results.append(_res(EXTRA, None, heard[hj], 0.0))
        else:
            heard_word = " ".join(heard[k] for k in hj) if kind == "split" else heard[hj]
            if sim >= 0.999:
                status = CORRECT
            elif sim >= CLOSE_LIMIT:
                status = CLOSE
            else:
                status = WRONG
            results.append(_res(status, expected[ei], heard_word, sim))

    if stop_where_reciter_stopped:
        _mark_not_reached(results)
    return results


def _relax(cost, back, i, j, value, op):
    if value < cost[i][j]:
        cost[i][j] = value
        back[i][j] = op


def _res(status, exp, heard, sim):
    return {
        "status": status,
        "ayah": exp[0] if exp else None,
        "expected": exp[1] if exp else None,
        "heard": heard,
        "similarity": round(sim, 2),
    }


def _mark_not_reached(results):
    """Words missing at the very end (after the last word said) are 'not reached',
    not mistakes. Extra noise words at the very end are dropped."""
    last_said = -1
    for k, r in enumerate(results):
        if r["status"] in (CORRECT, CLOSE):
            last_said = k
    for k in range(last_said + 1, len(results)):
        if results[k]["status"] == MISSING:
            results[k]["status"] = NOT_REACHED
    # remove trailing extra words after recitation ended
    while results and results[-1]["status"] == EXTRA and len(results) - 1 > last_said:
        results.pop()


# ---------------------------------------------------------------------------
# 3. Summary and HTML
# ---------------------------------------------------------------------------

def summary(results: list) -> dict:
    counts = {s: 0 for s in (CORRECT, CLOSE, WRONG, MISSING, EXTRA, NOT_REACHED)}
    for r in results:
        counts[r["status"]] += 1
    checked = counts[CORRECT] + counts[CLOSE] + counts[WRONG] + counts[MISSING]
    counts["score"] = round(100 * counts[CORRECT] / checked) if checked else 0
    return counts


_STYLE = {
    CORRECT: "color:#1a7f37;",
    CLOSE: "color:#9a6700;background:#fff8c5;border-radius:4px;",
    WRONG: "color:#cf222e;background:#ffebe9;border-radius:4px;",
    MISSING: "color:#cf222e;text-decoration:underline wavy;opacity:.75;",
    EXTRA: "color:#8250df;text-decoration:line-through;",
    NOT_REACHED: "color:#8c959f;",
}
_TITLE = {
    CORRECT: "Correct",
    CLOSE: "Almost correct - please check this word. You said: {heard}",
    WRONG: "Mistake. You said: {heard}",
    MISSING: "You skipped this word",
    EXTRA: "Extra word you said: {heard}",
    NOT_REACHED: "Not recited yet",
}


def to_html(results: list) -> str:
    parts = []
    current_ayah = None
    for r in results:
        if r["ayah"] is not None and r["ayah"] != current_ayah:
            if current_ayah is not None:
                parts.append(f'<span style="color:#8c959f;"> ﴿{_arabic_num(current_ayah)}﴾ </span>')
            current_ayah = r["ayah"]
        word = r["expected"] if r["expected"] is not None else f'[{r["heard"]}]'
        title = _TITLE[r["status"]].format(heard=r["heard"] or "")
        parts.append(
            f'<span title="{html.escape(title)}" style="{_STYLE[r["status"]]}padding:0 2px;">'
            f'{html.escape(word)}</span>'
        )
    if current_ayah is not None:
        parts.append(f'<span style="color:#8c959f;"> ﴿{_arabic_num(current_ayah)}﴾</span>')
    return ('<div dir="rtl" style="font-size:28px;line-height:2.2;'
            'font-family:\'Amiri\',\'Scheherazade New\',\'Traditional Arabic\',serif;">'
            + " ".join(parts) + "</div>")


def mistakes_table(results: list) -> list:
    """Rows for a table: [ayah, what to say, what you said, problem]."""
    rows = []
    names = {WRONG: "Wrong word", MISSING: "Skipped word",
             EXTRA: "Extra word", CLOSE: "Check this word"}
    for r in results:
        if r["status"] in names:
            rows.append([r["ayah"] or "", r["expected"] or "", r["heard"] or "",
                         names[r["status"]]])
    return rows


def _arabic_num(n: int) -> str:
    return str(n).translate(str.maketrans("0123456789", "٠١٢٣٤٥٦٧٨٩"))
