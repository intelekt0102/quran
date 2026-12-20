"""Quick tests for the comparison logic. Run:  python test_checker.py"""
from checker import align, normalize, summary, similarity

FATIHA_2_4 = [
    (2, "الْحَمْدُ"), (2, "لِلَّهِ"), (2, "رَبِّ"), (2, "الْعَالَمِينَ"),
    (3, "الرَّحْمَٰنِ"), (3, "الرَّحِيمِ"),
    (4, "مَالِكِ"), (4, "يَوْمِ"), (4, "الدِّينِ"),
]


def statuses(res):
    return [r["status"] for r in res]


def test_normalize():
    assert similarity(normalize("الرَّحْمَٰنِ"), "الرحمن") == 1.0
    assert similarity(normalize("ٱلْعَٰلَمِينَ"), normalize("الْعَالَمِينَ")) == 1.0
    assert normalize("ٱلْحَمْدُ لِلَّهِ") == "الحمد لله"
    assert normalize("إِيَّاكَ") == normalize("اياك")
    assert normalize("رَحْمَةً") == "رحمه"


def test_perfect():
    res = align(FATIHA_2_4, "الحمد لله رب العالمين الرحمن الرحيم مالك يوم الدين", 1, 2)
    assert all(s == "correct" for s in statuses(res)), statuses(res)
    assert summary(res)["score"] == 100


def test_with_harakat_and_istiadha():
    heard = "أعوذ بالله من الشيطان الرجيم ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَٰلَمِينَ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ مَٰلِكِ يَوْمِ ٱلدِّينِ"
    res = align(FATIHA_2_4, heard, 1, 2)
    assert all(s == "correct" for s in statuses(res)), statuses(res)


def test_wrong_missing_extra():
    # "رب" said as "ربنا", skipped "الرحيم", said "يوم" twice
    heard = "الحمد لله ربنا العالمين الرحمن مالك يوم يوم الدين"
    res = align(FATIHA_2_4, heard, 1, 2)
    st = statuses(res)
    assert "missing" in st and "extra" in st, st
    print("  mixed mistakes ->", [(r["expected"], r["heard"], r["status"]) for r in res])


def test_totally_wrong_word():
    heard = "الحمد لله رب الناس الرحمن الرحيم مالك يوم الدين"
    res = align(FATIHA_2_4, heard, 1, 2)
    bad = [r for r in res if r["status"] == "wrong"]
    assert len(bad) == 1 and bad[0]["heard"] == "الناس", res


def test_stopped_early():
    res = align(FATIHA_2_4, "الحمد لله رب العالمين", 1, 2)
    st = statuses(res)
    assert st[:4] == ["correct"] * 4 and set(st[4:]) == {"not_reached"}, st
    res = align(FATIHA_2_4, "الحمد لله رب العالمين", 1, 2, stop_where_reciter_stopped=False)
    assert statuses(res)[4:] == ["missing"] * 5


def test_merged_words():
    expected = [(1, "يَا"), (1, "أَيُّهَا"), (1, "النَّاسُ")]
    res = align(expected, "يَٰٓأَيُّهَا ٱلنَّاسُ")
    assert "missing" not in statuses(res) and "extra" not in statuses(res), res


def test_bismillah_in_other_surah():
    expected = [(1, "قُلْ"), (1, "هُوَ"), (1, "اللَّهُ"), (1, "أَحَدٌ")]
    res = align(expected, "بسم الله الرحمن الرحيم قل هو الله احد", surah=112, start_ayah=1)
    assert statuses(res) == ["correct"] * 4, statuses(res)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("OK ", name)
    print("All tests passed.")
