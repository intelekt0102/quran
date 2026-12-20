/* ===================================================================
 * ҚИРОАТ БИЛАН ОЧИШ (Tarteel uslubida)
 *
 * Oyatlar yopiq (🔒 L) bo'lganda mikrofonga qiroat qilasiz.
 * To'g'ri o'qisangiz — oyat ochiladi va keyingi oyatga o'tadi.
 * Xato o'qisangiz — oyat yopiq qoladi, xatolar ko'rsatiladi, qayta o'qiysiz.
 *
 * Hammasi brauzerning o'zida ishlaydi, server kerak emas:
 *   - recite_worker.js: Whisper modeli ovozni matnga aylantiradi (alohida oqimda);
 *   - recite_core.js: matnni oyat bilan so'zma-so'z solishtiradi;
 *   - oyat matni jsDelivr orqali olinadi (fawazahmed0/quran-api, "quran-simple").
 * Birinchi marta model (~130 MB) yuklanadi va brauzer keshida saqlanadi.
 * Ovoz hech qayerga yuborilmaydi.
 *
 * Asl kodga tegmaydi: mavjud funksiyalarni o'rab oladi (study-tools kabi).
 * Tugma: pastki chap paneldagi 🎙✓ yoki Q tugmasi.
 * =================================================================== */
(function () {
    "use strict";

    const QURAN_TEXT_URL = "https://cdn.jsdelivr.net/gh/fawazahmed0/quran-api@1/editions/ara-quransimple";
    const ALLOW_CLOSE = true;           // "deyarli to'g'ri" so'z ham o'tadi (false — qattiqroq)

    const SILENCE_MS = 1500;            // gapdan keyin shuncha jimlik bo'lsa — o'qish tugadi
    const PAUSE_MS = 450;               // qisqa to'xtash (vaqf) — shu joyda bo'lak kesilib, darrov tekshiriladi
    const MIN_SEG_S = 2.5;              // bo'lak shundan qisqa bo'lsa, keyingisiga qo'shiladi (qisqa bo'lakda model adashadi)
    const MAX_SEG_S = 12;               // to'xtamay o'qilsa ham shuncha soniyada bo'lak kesiladi
    const MAX_RECORD_MS = 180000;       // bitta oyat uchun eng ko'pi 3 daqiqa
    const CHECK_TIMEOUT_MS = 90000;     // bitta oyatni tekshirish uchun eng ko'p vaqt

    /* ---------- model (Web Worker) ---------- */
    let worker = null, modelState = "none", modelPct = 0, modelErr = "", reqId = 0;
    const pending = new Map();
    function startModel() {
        if (worker) return;
        modelState = "loading"; modelPct = 0;
        try {
            worker = new Worker("recite_worker.js", { type: "module" });
        } catch (e) { modelState = "error"; modelErr = String(e.message || e); render(); return; }
        worker.onmessage = (e) => {
            const m = e.data || {};
            if (m.type === "progress") { modelPct = m.total ? Math.round(100 * m.loaded / m.total) : 0; if (state === "loading") render(); }
            else if (m.type === "ready") { modelState = "ready"; window.__reciteDebug = { device: m.device, runs: [] }; if (on && state === "loading") listen(); }
            else if (m.type === "text" || m.type === "error") {
                if (m.type === "error" && m.id == null) { modelState = "error"; modelErr = m.message; worker = null; if (on) { state = "error"; lastError = "Моделни юклаб бўлмади. Интернетни текширинг, сўнг «Яна уриниш»ни босинг."; render(); } return; }
                if (m.type === "text" && window.__reciteDebug) window.__reciteDebug.runs.push([m.ms, m.text]);
                const p = pending.get(m.id);
                if (p) { pending.delete(m.id); m.type === "text" ? p.resolve(m.text) : p.reject(new Error(m.message)); }
            }
        };
        worker.onerror = () => { modelState = "error"; worker = null; if (on) { state = "error"; lastError = "Моделни ишга тушириб бўлмади (браузер жуда эски бўлиши мумкин)."; render(); } };
        worker.postMessage({ type: "load" });
    }
    function transcribe(pcm) {
        return new Promise((resolve, reject) => {
            if (!worker) { reject(new Error("no model")); return; }
            const id = ++reqId;
            pending.set(id, { resolve, reject });
            setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error("timeout")); } }, CHECK_TIMEOUT_MS);
            worker.postMessage({ type: "transcribe", id, audio: pcm }, [pcm.buffer]);
        });
    }

    /* ---------- oyat matni ---------- */
    const surahText = {};
    async function ayahText(s, a) {
        if (!surahText[s]) {
            const key = "quranSimple_v1:" + s;
            let list = null;
            try { list = JSON.parse(localStorage.getItem(key)); } catch (_) { }
            if (!list) {
                const r = await fetch(`${QURAN_TEXT_URL}/${s}.json`);
                if (!r.ok) throw new Error("text " + r.status);
                list = (await r.json()).chapter.map(x => x.text);
                try { localStorage.setItem(key, JSON.stringify(list)); } catch (_) { }
            }
            surahText[s] = list;
        }
        return surahText[s][a - 1];
    }

    /* ---------- ҳолат ---------- */
    const passed = new Set();           // to'g'ri o'qilib, ochilgan oyatlar
    let on = false;                     // rejim yoqilganmi
    let state = "idle";                 // idle | listening | checking | error | done
    let target = null;                  // hozir o'qilishi kerak bo'lgan oyat ("002-005")
    let stream = null, actx = null, micSrc = null, proc = null;
    let sess = null, listenToken = 0, lastResult = null, lastError = "";
    let btn = null, panel = null;

    /* ---------- ёрдамчилар ---------- */
    function label(v) {
        const [s, a] = v.split("-").map(n => parseInt(n, 10));
        const nm = (typeof surahNamesByNumber !== "undefined" && surahNamesByNumber[s]) || "";
        return `${String(nm).replace(/^\d+\.\s*/, "")} ${s}:${a}`.trim();
    }
    function overlaysOf(v) {
        return bookWrapper.querySelectorAll(`.overlay[data-verse="${v}"]`);
    }
    function versesInOrder() {
        return getUniqueVersesOnOpenPages().filter(v => v && !v.endsWith("-000"));
    }
    function firstUnpassed() {
        return versesInOrder().find(v => !passed.has(v)) || null;
    }
    function esc(t) {
        return String(t == null ? "" : t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    }

    /* ---------- кўриниш ---------- */
    function buildUI() {
        const st = document.createElement("style");
        st.textContent = `
        body.recite-mode.memorize-masked .overlay.selected:not(.revealed),
        body.recite-mode.memorize-masked .overlay.range-selected:not(.revealed) {
            background: #ffffff !important; box-shadow: 0 1px 0 1px #ffffff, 0 -1px 0 1px #ffffff !important; opacity: 1 !important;
        }
        body.recite-mode.memorize-masked .overlay.recite-target:not(.revealed) {
            background: #ecfdf5 !important; opacity: 1 !important;
            box-shadow: 0 1px 0 1px #ecfdf5, 0 -1px 0 1px #ecfdf5, inset 0 -3px 0 #10b981 !important;
        }
        body.recite-mode.recite-listening.memorize-masked .overlay.recite-target:not(.revealed) {
            outline: 2px solid #10b981; outline-offset: 1px; animation: reciteTarget 1.4s ease-in-out infinite;
        }
        @keyframes reciteTarget { 50% { outline-color: rgba(16, 185, 129, 0.15); } }
        body.memorize-masked .overlay.recite-bad:not(.revealed) {
            background: #fee2e2 !important; opacity: 1 !important;
            box-shadow: 0 1px 0 1px #fee2e2, 0 -1px 0 1px #fee2e2, inset 0 -3px 0 #dc2626 !important;
        }
        body.memorize-masked .overlay.recite-ok:not(.revealed) {
            background: #bbf7d0 !important; opacity: 1 !important;
            box-shadow: 0 1px 0 1px #bbf7d0, 0 -1px 0 1px #bbf7d0 !important;
        }
        .study-dock button.recite-on { background: #047857; color: #fff; border-color: #6ee7b7; }
        .recite-panel {
            position: fixed; z-index: 3060; right: 12px; bottom: calc(var(--player-h, 64px) + 12px);
            width: min(360px, calc(100vw - 24px)); display: none; padding: 10px 12px; text-align: left;
            color: var(--cream-text, #f5ead8);
            background: linear-gradient(145deg, var(--panel-espresso, #3b2a20), var(--panel-espresso-deep, #24180f));
            border: 1px solid var(--bronze-border, #8a6a45); border-radius: 14px;
            box-shadow: 0 10px 28px rgba(24, 15, 10, 0.5);
        }
        body.recite-mode .recite-panel { display: block; }
        body.panels-hidden .recite-panel { display: none; }
        .recite-panel .rc-head { display: flex; justify-content: space-between; align-items: center; gap: 8px;
            font-size: 13px; font-weight: 700; color: var(--bronze-light, #e6c594); }
        .recite-panel .rc-state { margin: 8px 0; font-size: 13.5px; line-height: 1.45; }
        .recite-panel .rc-state.ok { color: #86efac; }
        .recite-panel .rc-state.bad { color: #fca5a5; }
        .recite-panel .rc-list { margin: 0 0 8px; padding-left: 18px; font-size: 13px; color: var(--cream-muted, #cbbba8); }
        .recite-panel .rc-list li { margin: 2px 0; }
        .recite-panel .ar { font-family: 'Amiri', serif; font-size: 18px; direction: rtl; unicode-bidi: isolate; }
        .recite-panel .rc-row { display: flex; flex-wrap: wrap; gap: 6px; }
        .recite-panel button { height: 32px; padding: 0 10px; font-size: 12.5px; }
        .recite-panel .rc-x { height: 26px; width: 26px; padding: 0; }
        .recite-panel .rc-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: #22c55e;
            margin-right: 6px; animation: recPulse 1.2s infinite; }
        `;
        document.head.appendChild(st);

        btn = document.createElement("button");
        btn.className = "icon-btn";
        btn.id = "dockReciteBtn";
        btn.title = "Қироат билан очиш: тўғри ўқисангиз оят очилади (Q)";
        btn.innerHTML = `<svg class="svg-icon" viewBox="0 0 24 24"><path d="M9 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"></path><path d="M15 10v1a6 6 0 0 1-12 0v-1"></path><line x1="9" y1="17" x2="9" y2="21"></line><polyline points="14 18 17 21 23 14"></polyline></svg>`;
        btn.addEventListener("click", () => { btn.blur(); toggle(); });
        const dock = document.querySelector(".study-dock");
        if (dock) {
            const stat = dock.querySelector(".dock-stat");
            dock.insertBefore(btn, stat || null);
        } else {
            btn.style.cssText = "position:fixed;left:12px;bottom:90px;z-index:3050;";
            document.body.appendChild(btn);
        }

        panel = document.createElement("div");
        panel.className = "recite-panel";
        document.body.appendChild(panel);
        panel.addEventListener("click", (e) => {
            const b = e.target.closest("[data-act]");
            if (!b) return;
            b.blur();
            const act = b.dataset.act;
            if (act === "close") stop();
            else if (act === "done") finishNow();
            else if (act === "skip") skip();
            else if (act === "hint") hint();
            else if (act === "retry") listen();
        });

        const grid = document.querySelector(".shortcut-grid");
        if (grid) grid.insertAdjacentHTML("beforeend",
            `<div><kbd>Q</kbd>Қироат билан очиш</div><div><kbd>Enter</kbd>Ўқиб бўлдим (текшириш)</div>`);
    }

    function render() {
        if (!btn || !panel) return;
        btn.classList.toggle("recite-on", on);
        document.body.classList.toggle("recite-mode", on);
        document.body.classList.toggle("recite-listening", on && state === "listening");
        if (!on) { panel.innerHTML = ""; return; }

        let html = `<div class="rc-head"><span>🎙 Қироат билан очиш${target ? " · " + esc(label(target)) : ""}</span>
            <button class="icon-btn rc-x" data-act="close" title="Ёпиш">✕</button></div>`;
        let cls = "", text = "", list = "", buttons = "";

        if (state === "listening") {
            text = `<span class="rc-dot"></span>Ўқинг: <b>${esc(label(target))}</b>. Тугатгач бир оз жим туринг ёки «Тугатдим»ни босинг.`;
            buttons = `<button data-act="done">✓ Тугатдим</button><button data-act="skip">Кейингиси ⏭</button><button data-act="hint">👁 Кўрсатма</button>`;
        } else if (state === "loading") {
            text = `⏳ Модель юкланмоқда${modelPct ? " · " + modelPct + "%" : ""}... Биринчи марта бир неча дақиқа олиши мумкин, кейин тез очилади.`;
        } else if (state === "checking") {
            text = "⏳ Текширилмоқда...";
        } else if (state === "error") {
            cls = "bad";
            text = esc(lastError);
            buttons = `<button data-act="retry">↻ Яна уриниш</button>`;
        } else if (state === "done") {
            cls = "ok";
            text = "✓ Саҳифадаги барча оятлар очилди. Кейинги саҳифага ўтсангиз, давом этамиз.";
        }

        if (lastResult && !lastResult.passed && state === "listening") {
            cls = "bad";
            text = `✗ Хато бор, оят ёпиқ қолди. Яна ўқинг.<br>` + text;
            list = mistakesHtml(lastResult);
        }
        panel.innerHTML = html + `<div class="rc-state ${cls}">${text}</div>` + list +
            (buttons ? `<div class="rc-row">${buttons}</div>` : "");
    }

    function mistakesHtml(res) {
        if (!res.heard) return `<ul class="rc-list"><li>Овоз эшитилмади. Микрофонга яқинроқ ўқинг.</li></ul>`;
        const items = [];
        (res.words || []).forEach(w => {
            if (w.status === "wrong") items.push(`${w.position}-сўз нотўғри. Сиз айтдингиз: <span class="ar">${esc(w.heard)}</span>`);
            else if (w.status === "missing") items.push(`${w.position}-сўз тушиб қолди`);
            else if (w.status === "extra") items.push(`Ортиқча сўз: <span class="ar">${esc(w.heard)}</span>`);
            else if (w.status === "close") items.push(`${w.position}-сўзни текширинг: <span class="ar">${esc(w.heard)}</span>`);
        });
        if (!items.length) return "";
        return `<ul class="rc-list">${items.slice(0, 8).map(i => `<li>${i}</li>`).join("")}${items.length > 8 ? `<li>... яна ${items.length - 8} та</li>` : ""}</ul>`;
    }

    function markTarget() {
        bookWrapper.querySelectorAll(".overlay.recite-target").forEach(el => el.classList.remove("recite-target"));
        if (on && target) overlaysOf(target).forEach(el => el.classList.add("recite-target"));
    }
    function flash(v, cls, ms) {
        overlaysOf(v).forEach(el => el.classList.add(cls));
        setTimeout(() => overlaysOf(v).forEach(el => el.classList.remove(cls)), ms);
    }
    function reveal(v) {
        overlaysOf(v).forEach(el => { el.classList.remove("recite-target", "recite-bad"); el.classList.add("revealed"); });
    }
    function scrollToTarget() {
        const el = target && overlaysOf(target)[0];
        if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: "nearest", behavior: "smooth" }); } catch (_) { } }
    }

    /* ---------- микрофон ---------- */
    async function openMic() {
        if (stream) return true;
        if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            showStatus("Бу қурилмада овоз ёзиб бўлмайди (HTTPS ва янги браузер керак)", 4000);
            return false;
        }
        // AudioContext tugma bosilgan zahoti yaratiladi (iPhone'da keyin ruxsat bermaydi).
        // Iloji bo'lsa 16 kHz da ochamiz: brauzer o'zi to'g'ri qayta namunalaydi.
        const AC = window.AudioContext || window.webkitAudioContext;
        try { actx = new AC({ sampleRate: 16000 }); } catch (_) { try { actx = new AC(); } catch (_) { actx = null; } }
        if (actx && actx.state === "suspended") actx.resume().catch(() => { });
        if (!actx) { showStatus("Бу браузерда овозни ўқиб бўлмайди", 4000); return false; }
        try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        } catch (err) {
            showStatus(err && err.name === "NotAllowedError" ? "Микрофонга рухсат берилмади" : "Микрофон топилмади ёки очилмади", 3500);
            closeMic();
            return false;
        }
        try {
            micSrc = actx.createMediaStreamSource(stream);
        } catch (_) {
            // ba'zi brauzerlar 16 kHz kontekstga mikrofon ulamaydi — oddiy kontekst bilan qayta
            try { actx.close(); } catch (__) { }
            actx = new AC();
            micSrc = actx.createMediaStreamSource(stream);
        }
        proc = actx.createScriptProcessor(4096, 1, 1);
        const mute = actx.createGain(); mute.gain.value = 0;
        micSrc.connect(proc); proc.connect(mute); mute.connect(actx.destination);
        proc.onaudioprocess = (e) => { if (sess) onAudio(e.inputBuffer.getChannelData(0)); };
        return true;
    }
    function closeMic() {
        if (proc) { try { proc.disconnect(); } catch (_) { } proc.onaudioprocess = null; proc = null; }
        if (micSrc) { try { micSrc.disconnect(); } catch (_) { } micSrc = null; }
        if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
        if (actx) { try { actx.close(); } catch (_) { } actx = null; }
    }

    /* ---------- 16 kHz ga o'tkazish (kontekst 16 kHz bo'lmasa) ---------- */
    function resampleTo16k(input, st) {
        const rate = actx.sampleRate;
        if (rate === 16000) return input.slice();
        const step = rate / 16000, out = [];
        let pos = st.pos;
        while (pos < input.length - 1) {
            const i = Math.floor(pos), f = pos - i;
            const a = i < 0 ? st.prev : input[i];
            out.push(a + (input[i + 1] - a) * f);
            pos += step;
        }
        st.pos = pos - input.length;
        st.prev = input[input.length - 1];
        return Float32Array.from(out);
    }

    /* ---------- tinglash: o'qiyotganingizda bo'lakma-bo'lak tekshirish ----------
     * Ovoz 16 kHz da yig'iladi. Qisqa to'xtashda (vaqf) bo'lak kesilib, darrov modelga
     * yuboriladi — siz keyingi so'zlarni o'qiyotganda u tekshirilib turadi.
     * Har bo'lakdan keyin shu paytgacha eshitilgan matn oyat bilan solishtiriladi:
     * oyat to'liq va to'g'ri o'qilgan bo'lsa, oxirgi jimlikni kutmasdan darrov ochiladi. */
    function endSession() {
        if (sess) sess.closed = true;
        sess = null;
        listenToken++;
    }

    function listen() {
        if (!on || !stream) return;
        endSession();
        if (!target) target = firstUnpassed();
        markTarget();
        if (!target) { state = "done"; render(); return; }
        if (modelState !== "ready") {
            if (modelState === "error" || !worker) startModel();
            state = "loading"; render(); return;
        }
        const verse = target;
        const [s, a] = verse.split("-").map(n => parseInt(n, 10));
        sess = {
            token: ++listenToken, verse, s, a,
            text: ayahText(s, a),
            chunks: [], total: 0, segStart: 0, segSpeech: false,
            rs: { pos: 0, prev: 0 },
            noise: 0, noiseN: 0, loud: 0, spoke: false, quietSamples: 0,
            texts: [], jobs: [], ended: false, closed: false, verdict: false
        };
        sess.text.catch(() => { });
        state = "listening";
        render();
        scrollToTarget();
    }

    function takeSamples(se, from, to) {      // [from, to) oralig'idagi namunalar
        const out = new Float32Array(Math.max(0, to - from));
        let off = 0, w = 0;
        for (const c of se.chunks) {
            const cs = off, ce = off + c.length;
            if (ce > from && cs < to) {
                const a = Math.max(from, cs) - cs, b = Math.min(to, ce) - cs;
                out.set(c.subarray(a, b), w); w += b - a;
            }
            off = ce;
        }
        return out;
    }

    function cutSegment(se, at) {
        const len = at - se.segStart;
        if (len <= 0) return;
        const hadSpeech = se.segSpeech;
        const pcm = takeSamples(se, se.segStart, at);
        se.segStart = at;
        se.segSpeech = false;
        if (!hadSpeech || len < 16000 * 0.3) return;
        const idx = se.texts.length;
        se.texts.push(null);
        const job = transcribe(pcm).then(t => { se.texts[idx] = t; }, () => { se.texts[idx] = ""; se.failed = true; })
            .then(() => evaluate(se));
        se.jobs.push(job);
    }

    function onAudio(input) {
        const se = sess;
        if (!se || se.ended || !on || state !== "listening") return;
        const x = resampleTo16k(input, se.rs);
        if (!x.length) return;
        se.chunks.push(x);
        se.total += x.length;

        let sum = 0;
        for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
        const rms = Math.sqrt(sum / x.length);
        if (se.total < 16000 * 0.5) { se.noise += rms; se.noiseN++; return; }   // shovqin darajasini o'lchash
        const thr = Math.max(0.012, (se.noiseN ? se.noise / se.noiseN : 0) * 2.5);
        if (rms > thr) {
            se.loud++;
            if (se.loud >= 2) { se.spoke = true; se.segSpeech = true; }
            se.quietSamples = 0;
        } else {
            se.loud = 0;
            if (se.spoke) se.quietSamples += x.length;
        }
        const segLen = se.total - se.segStart;
        // qisqa to'xtash: to'xtash o'rtasidan kesamiz
        if (se.segSpeech && se.quietSamples >= 16000 * PAUSE_MS / 1000 && segLen >= 16000 * MIN_SEG_S) {
            cutSegment(se, se.total - Math.floor(se.quietSamples / 2));
        } else if (segLen >= 16000 * MAX_SEG_S) {
            cutSegment(se, se.total);
        }
        if ((se.spoke && se.quietSamples >= 16000 * SILENCE_MS / 1000) || se.total >= 16000 * MAX_RECORD_MS / 1000) {
            finishNow();
        }
    }

    function finishNow() {
        const se = sess;
        if (!se || se.ended || state !== "listening") return;
        se.ended = true;
        cutSegment(se, se.total);
        se.chunks = [];
        state = "checking";
        render();
        evaluate(se);
    }

    async function evaluate(se) {
        if (se.closed || se.verdict || !on) return;
        let text;
        try { text = await se.text; }
        catch (_) {
            if (!se.ended) return;
            se.verdict = true;
            lastError = "Оят матнини юклаб бўлмади. Интернетни текширинг, сўнг «Яна уриниш»ни босинг.";
            state = "error"; render(); return;
        }
        if (se.closed || se.verdict || !on) return;
        // oldingi bo'laklar tayyor bo'lgan qismigacha
        const ready = [];
        for (const t of se.texts) { if (t == null) break; ready.push(t); }
        const allDone = ready.length === se.texts.length;
        const res = ReciteCore.checkAyah(text, ready.join(" "), se.s, se.a, ALLOW_CLOSE);
        if (res.passed) { se.verdict = true; se.ended = true; done(se, res); return; }
        if (se.ended && allDone) {
            se.verdict = true;
            if (se.failed && !ready.join("").trim()) {
                lastError = "Текширишда хатолик бўлди. «Яна уриниш»ни босинг.";
                state = "error"; render(); return;
            }
            done(se, res);
        }
    }

    function done(se, res) {
        if (se.closed || !on || se.verse !== target) return;
        const verse = se.verse;
        endSession();
        lastResult = res;
        if (res.passed) {
            passed.add(verse);
            flash(verse, "recite-ok", 700);
            setTimeout(() => reveal(verse), 650);
            showStatus(`✓ Тўғри! ${label(verse)} очилди`, 1800);
            target = firstUnpassed();
            lastResult = null;
            setTimeout(listen, 900);
        } else {
            flash(verse, "recite-bad", 1600);
            showStatus("✗ Хато бор, оят ёпиқ қолди", 1800);
            setTimeout(listen, 700);
        }
    }

    /* ---------- бошқарув ---------- */
    async function start() {
        if (typeof ReciteCore === "undefined" || !window.Worker) {
            showStatus("Бу браузерда қироатни текшириб бўлмайди", 4000);
            return;
        }
        if (!(await openMic())) return;
        startModel();
        if (!document.body.classList.contains("memorize-masked")) memorizeResetPage();   // oyatlarni yopish
        try { audio.pause(); preloadAudio.pause(); playBtn.innerHTML = ICONS.play; } catch (_) { }
        on = true;
        lastResult = null;
        target = firstUnpassed();
        showStatus("Қироат билан очиш ёқилди", 1800);
        listen();
    }
    function stop() {
        on = false;
        endSession();
        closeMic();
        state = "idle";
        target = null;
        lastResult = null;
        markTarget();
        render();
        showStatus("Қироат билан очиш ўчирилди", 1500);
    }
    function toggle() { if (on) stop(); else start(); }

    function skip() {      // oyatni ochmasdan keyingisiga o'tish
        if (!on || !target) return;
        const list = versesInOrder().filter(v => !passed.has(v));
        const i = list.indexOf(target);
        target = list[i + 1] || null;
        lastResult = null;
        if (!target) { endSession(); state = "done"; markTarget(); render(); return; }
        listen();
    }
    function hint() {      // oyatni ko'rsatib qo'yish (to'g'ri deb hisoblanmaydi)
        if (!on || !target) return;
        const v = target;
        overlaysOf(v).forEach(el => el.classList.add("revealed"));
        setTimeout(() => {
            if (!passed.has(v)) overlaysOf(v).forEach(el => el.classList.remove("revealed"));
        }, 3000);
    }

    /* ---------- мавжуд функцияларга уланиш (асл кодга тегмасдан) ---------- */
    let retargetTimer = null;
    const _renderPageOverlays = renderPageOverlays;
    renderPageOverlays = function (holderEl) {
        const r = _renderPageOverlays.apply(this, arguments);
        try {
            holderEl.querySelectorAll(".overlay").forEach(el => {
                if (passed.has(el.getAttribute("data-verse"))) el.classList.add("revealed");
            });
            if (on) {
                clearTimeout(retargetTimer);
                retargetTimer = setTimeout(() => {
                    if (!on || state === "checking") return;
                    if (!target || !versesInOrder().includes(target)) {   // sahifa almashdi
                        target = firstUnpassed();
                        lastResult = null;
                        listen();
                    } else {
                        markTarget();
                    }
                }, 80);
            }
        } catch (e) { console.warn(e); }
        return r;
    };

    // Rejim yoqilganda oyatni bosish uni ochmaydi — o'sha oyatni o'qish uchun tanlaydi
    const _playVerse = playVerse;
    playVerse = function (verseCode) {
        if (!on) return _playVerse.apply(this, arguments);
        setTimeout(() => {
            selectedVersesRange = [];
            currentVerse = null;
            updateOverlaySelectionVisuals();
        }, 0);
        if (!verseCode || passed.has(verseCode)) return;
        if (state === "checking") return;
        target = verseCode;
        lastResult = null;
        listen();
    };

    const _togglePlay = togglePlay;
    togglePlay = function () {
        if (on) { finishNow(); return; }      // rejimda qori ovozi o'ynamaydi (mikrofonga tushmasin)
        return _togglePlay.apply(this, arguments);
    };

    const _memorizeResetPage = memorizeResetPage;
    memorizeResetPage = function () {
        passed.clear();
        lastResult = null;
        const r = _memorizeResetPage.apply(this, arguments);
        if (on && state !== "checking") { target = firstUnpassed(); listen(); }
        return r;
    };

    document.addEventListener("keydown", (e) => {
        const t = e.target && e.target.tagName;
        if (t === "INPUT" || t === "SELECT" || t === "TEXTAREA") return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.code === "KeyQ") { e.preventDefault(); toggle(); }
        else if (on && (e.code === "Enter" || e.code === "NumpadEnter")) { e.preventDefault(); finishNow(); }
    });
    window.addEventListener("pagehide", () => { if (on) stop(); });

    /* ---------- ишга тушириш ---------- */
    buildUI();
    render();
})();
