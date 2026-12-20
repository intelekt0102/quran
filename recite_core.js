/* recite_core.js — Qur'on matnini so'zma-so'z solishtirish (checker.py ning JS nusxasi).
 * Brauzerda ham, Node'da ham ishlaydi. Tashqi kutubxona kerak emas. */
(function (root) {
    "use strict";

    // Harakatlar, tanvin, shadda, sukun, vaqf belgilari, tatvil
    const DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u06D6-\u06ED\u0640]/g;
    const LETTER_MAP = {
        "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ٲ": "ا", "ٳ": "ا",
        "ى": "ي", "ی": "ي", "ئ": "ي", "ؤ": "و", "ة": "ه", "ک": "ك",
        "ء": "", "\u0670": "ا"
    };
    const NON_ARABIC = /[^\u0621-\u064A ]/g;

    function normalize(text) {
        let t = String(text || "").replace(DIACRITICS, "");
        t = t.replace(/[أإآٱٲٳىیئؤةکء\u0670]/g, c => LETTER_MAP[c]);
        return t.replace(NON_ARABIC, " ").replace(/\s+/g, " ").trim();
    }
    function words(text) { const n = normalize(text); return n ? n.split(" ") : []; }

    const BISMILLAH = words("بسم الله الرحمن الرحيم");
    const ISTIADHA = words("أعوذ بالله من الشيطان الرجيم");

    // difflib.SequenceMatcher.ratio() ga yaqin: 2*LCS / (len a + len b)
    function ratio(a, b) {
        if (a === b) return 1;
        const n = a.length, m = b.length;
        if (!n || !m) return 0;
        let prev = new Array(m + 1).fill(0), cur = new Array(m + 1).fill(0);
        for (let i = 1; i <= n; i++) {
            for (let j = 1; j <= m; j++) {
                cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
            }
            [prev, cur] = [cur, prev];
        }
        return 2 * prev[m] / (n + m);
    }
    function skeleton(w) { return w.slice(0, 1) + w.slice(1).replace(/ا/g, ""); }
    function similarity(a, b) {
        if (a === b || skeleton(a) === skeleton(b)) return 1;
        return ratio(a, b);
    }

    function stripOpening(heard, surah, startAyah) {
        let changed = true;
        while (changed) {
            changed = false;
            for (const op of [ISTIADHA, BISMILLAH]) {
                if (surah === 1 && startAyah === 1 && op === BISMILLAH) continue;
                const n = op.length;
                if (heard.length >= n && ratio(heard.slice(0, n).join(" "), op.join(" ")) >= 0.8) {
                    heard = heard.slice(n);
                    changed = true;
                }
            }
        }
        return heard;
    }

    const CLOSE_LIMIT = 0.75, JOIN_LIMIT = 0.9;
    const subCost = s => (s >= CLOSE_LIMIT ? 1 - s : 1.2);

    /* expected: [[ayahNo, word], ...]; heardText: modeldan kelgan matn.
     * Natija: [{status, ayah, expected, heard, similarity}] — status:
     * correct | close | wrong | missing | extra */
    function align(expected, heardText, surah, startAyah) {
        const exp = expected.map(e => normalize(e[1]));
        const heard = stripOpening(words(heardText), surah || 0, startAyah || 1);
        const n = exp.length, m = heard.length;
        const cost = [], back = [];
        for (let i = 0; i <= n; i++) { cost.push(new Array(m + 1).fill(Infinity)); back.push(new Array(m + 1).fill(null)); }
        cost[0][0] = 0;
        const relax = (i, j, v, op) => { if (v < cost[i][j]) { cost[i][j] = v; back[i][j] = op; } };
        for (let i = 0; i <= n; i++) {
            for (let j = 0; j <= m; j++) {
                const c = cost[i][j];
                if (c === Infinity) continue;
                if (i < n && j < m) { const s = similarity(exp[i], heard[j]); relax(i + 1, j + 1, c + subCost(s), ["sub", s]); }
                // teng holatda so'zni oldinroq joylashtiramiz: oxirdagi tushgan/ortiqcha so'z biroz arzonroq
                if (i < n) relax(i + 1, j, c + (j === m ? 0.99 : 1), ["del"]);
                if (j < m) relax(i, j + 1, c + (i === n ? 0.99 : 1), ["ins"]);
                if (i + 1 < n && j < m) {
                    const s = similarity(exp[i] + exp[i + 1], heard[j]);
                    if (s >= JOIN_LIMIT) relax(i + 2, j + 1, c + subCost(s), ["merge", s]);
                }
                if (i < n && j + 1 < m) {
                    const s = similarity(exp[i], heard[j] + heard[j + 1]);
                    if (s >= JOIN_LIMIT) relax(i + 1, j + 2, c + subCost(s), ["split", s]);
                }
            }
        }
        const ops = [];
        let i = n, j = m;
        while (i > 0 || j > 0) {
            const op = back[i][j];
            if (op[0] === "sub") { ops.push(["sub", i - 1, j - 1, op[1]]); i--; j--; }
            else if (op[0] === "del") { ops.push(["del", i - 1, null, 0]); i--; }
            else if (op[0] === "ins") { ops.push(["ins", null, j - 1, 0]); j--; }
            else if (op[0] === "merge") { ops.push(["sub", i - 1, j - 1, op[1]]); ops.push(["sub", i - 2, j - 1, op[1]]); i -= 2; j--; }
            else { ops.push(["split", i - 1, [j - 2, j - 1], op[1]]); i--; j -= 2; }
        }
        ops.reverse();
        return ops.map(([kind, ei, hj, sim]) => {
            const e = ei == null ? null : expected[ei];
            if (kind === "del") return res("missing", e, null, 0);
            if (kind === "ins") return res("extra", null, heard[hj], 0);
            const hw = kind === "split" ? hj.map(k => heard[k]).join(" ") : heard[hj];
            return res(sim >= 0.999 ? "correct" : sim >= CLOSE_LIMIT ? "close" : "wrong", e, hw, sim);
        });
    }
    function res(status, e, heard, sim) {
        return { status, ayah: e ? e[0] : null, expected: e ? e[1] : null, heard, similarity: Math.round(sim * 100) / 100 };
    }

    /* Bitta oyatni tekshirish. allowClose: "deyarli to'g'ri" so'z ham o'tadimi */
    /* Oyat so'zlari (1-oyat boshidagi basmala olib tashlanadi, Fotihadan tashqari) */
    function ayahWords(ayahText, surah, ayah) {
        let p = String(ayahText || "").split(/\s+/).filter(Boolean);
        if (ayah === 1 && surah !== 1 && surah !== 9 && p.length > 4 &&
            p.slice(0, 4).every((w, k) => similarity(normalize(w), BISMILLAH[k]) === 1)) p = p.slice(4);
        return p;
    }

    function checkAyah(ayahText, heardText, surah, ayah, allowClose) {
        const expected = ayahWords(ayahText, surah, ayah).map(w => [ayah, w]);
        const results = align(expected, heardText, surah, ayah);
        const ok = allowClose === false ? ["correct"] : ["correct", "close"];
        const counts = { correct: 0, close: 0, wrong: 0, missing: 0, extra: 0 };
        results.forEach(r => counts[r.status]++);
        const checked = counts.correct + counts.close + counts.wrong + counts.missing;
        let pos = 0;
        const wordsOut = results.map(r => { if (r.expected != null) pos++; return { status: r.status, position: pos, expected: r.expected, heard: r.heard }; });
        return {
            surah, ayah, heard: heardText,
            passed: normalize(heardText).length > 0 && results.every(r => ok.includes(r.status)),
            score: checked ? Math.round(100 * counts.correct / checked) : 0,
            counts, words: wordsOut
        };
    }

    const api = { normalize, words, similarity, align, checkAyah, ayahWords };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else root.ReciteCore = api;
})(typeof window !== "undefined" ? window : globalThis);
