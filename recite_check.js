/* ===================================================================
 * ҚИРОАТ БИЛАН ОЧИШ (Tarteel uslubida)
 *
 * Oyatlar yopiq (🔒 L) bo'lganda mikrofonni bir marta yoqasiz va to'xtamasdan o'qiysiz.
 * Har bir oyat to'g'ri o'qilishi bilan o'zi ochiladi, keyingisiga o'tadi — hech narsa bosish shart emas.
 * Xato o'qilgan oyat yopiq qoladi (qizil), xatolar panelda ko'rsatiladi; uni bosib qayta o'qish mumkin.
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

    const SILENCE_MS = 4000;            // shuncha jimlik bo'lsa — joriy oyat o'qilgani bo'yicha baholanadi (to'g'ri oyat buni kutmaydi)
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
    let sess = null, listenToken = 0, lastResult = null, lastError = "", noiseEst = null;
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
        body.memorize-masked .overlay.recite-failed:not(.revealed) {
            background: #fff1f2 !important; opacity: 1 !important;
            box-shadow: 0 1px 0 1px #fff1f2, 0 -1px 0 1px #fff1f2, inset 0 -3px 0 #f87171 !important;
        }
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
            else if (act === "done") finalizeNow();
            else if (act === "skip") skip();
            else if (act === "hint") hint();
            else if (act === "retry") listen();
        });

        const grid = document.querySelector(".shortcut-grid");
        if (grid) grid.insertAdjacentHTML("beforeend",
            `<div><kbd>Q</kbd>Қироат билан очиш</div><div><kbd>Enter</kbd>Жорий оятни ҳозир текшириш</div>`);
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
            const busy = sess && sess.inflight > 0 ? " ⏳" : "";
            text = `<span class="rc-dot"></span>Ўқийверинг: <b>${esc(label(target))}</b>. Тўғри ўқилган оят ўзи очилади.${busy}`;
            buttons = `<button data-act="skip">Кейингиси ⏭</button><button data-act="hint">👁 Кўрсатма</button>`;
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
            text = "✓ Саҳифа тугади. Кейинги саҳифага ўтсангиз, давом этамиз.";
        }

        if (lastResult && !lastResult.passed && (state === "listening" || state === "done")) {
            cls = "bad";
            text = `✗ ${esc(label(lastResult.verse))}: хато бор, ёпиқ қолди.<br>` + text;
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
        const mute = actx.createGain(); mute.gain.value = 0;
        // AudioWorklet alohida oqimda ishlaydi: kompyuter band bo'lsa ham ovoz uzilmaydi.
        // Bo'lmasa (eski brauzer) — ScriptProcessor.
        try {
            if (!actx.audioWorklet) throw new Error("no worklet");
            const code = `class Cap extends AudioWorkletProcessor {
                constructor() { super(); this.buf = new Float32Array(2048); this.n = 0; }
                process(inputs) {
                    const ch = inputs[0] && inputs[0][0];
                    if (ch) for (let i = 0; i < ch.length; i++) {
                        this.buf[this.n++] = ch[i];
                        if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice()); this.n = 0; }
                    }
                    return true;
                }
            }
            registerProcessor("recite-capture", Cap);`;
            const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
            await actx.audioWorklet.addModule(url);
            proc = new AudioWorkletNode(actx, "recite-capture");
            proc.port.onmessage = (e) => { if (sess) onAudio(e.data); };
        } catch (_) {
            proc = actx.createScriptProcessor(4096, 1, 1);
            proc.onaudioprocess = (e) => { if (sess) onAudio(e.inputBuffer.getChannelData(0)); };
        }
        micSrc.connect(proc); proc.connect(mute); mute.connect(actx.destination);
        return true;
    }
    function closeMic() {
        if (proc) { try { proc.disconnect(); } catch (_) { } proc.onaudioprocess = null; if (proc.port) proc.port.onmessage = null; proc = null; }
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

    /* ---------- tinglash: uzluksiz, oyatma-oyat ----------
     * Mikrofon bir marta yoqiladi. Ovoz 16 kHz da yig'iladi, qisqa to'xtashda (vaqf) bo'lak
     * kesilib modelga yuboriladi — siz o'qishda davom etasiz. Eshitilgan so'zlar navbatdagi
     * oyat (va undan keyingi oyat) bilan solishtiriladi:
     *   - oyat oxirigacha o'qilsa: to'g'ri bo'lsa ochiladi, xato bo'lsa yopiq qoladi (qizil);
     *     ortib qolgan so'zlar keyingi oyatga o'tadi va tinglash to'xtamaydi;
     *   - uzoq jimlik (SILENCE_MS) bo'lsa: shu paytgacha o'qilgani bo'yicha baholanadi;
     *     xato bo'lsa, o'sha oyat qayta o'qiladi. */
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
        sess = {
            token: ++listenToken,
            chunks: [], base: 0, total: 0, segStart: 0, segSpeech: false,
            rs: { pos: 0, prev: 0 },
            loud: 0, spoke: false, quietSamples: 0,
            texts: [], nextIdx: 0, inflight: 0, buf: "", finalizeWanted: false,
            chain: Promise.resolve(), closed: false
        };
        state = "listening";
        render();
        scrollToTarget();
    }

    function takeSamples(se, from, to) {      // [from, to) oralig'idagi namunalar
        const out = new Float32Array(Math.max(0, to - from));
        let off = se.base, w = 0;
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

    function cutSegment(se, at, thenFinalize) {
        const len = at - se.segStart;
        const hadSpeech = se.segSpeech;
        const pcm = len > 0 ? takeSamples(se, se.segStart, at) : null;
        se.segStart = Math.max(se.segStart, at);
        se.segSpeech = false;
        // kerak bo'lmagan eski namunalarni tashlab yuboramiz (xotira to'lmasin)
        while (se.chunks.length && se.base + se.chunks[0].length <= se.segStart) { se.base += se.chunks[0].length; se.chunks.shift(); }
        if (pcm && hadSpeech && len >= 16000 * 0.3) {
            const idx = se.texts.length;
            se.texts.push(null);
            se.inflight++;
            render();
            transcribe(pcm).then(t => { se.texts[idx] = t; }, () => { se.texts[idx] = ""; })
                .then(() => { se.inflight--; consume(se); });
        }
        if (thenFinalize) { se.finalizeWanted = true; maybeFinalize(se); }
    }
    // baholash barcha bo'laklar matnga aylangandan keyin (navbatni to'xtatmasdan)
    function maybeFinalize(se) {
        if (!se.finalizeWanted || se.closed || se.inflight > 0 || se.nextIdx < se.texts.length) return;
        se.finalizeWanted = false;
        se.chain = se.chain.then(() => finalize(se));
    }

    function onAudio(input) {
        const se = sess;
        if (!se || se.closed || !on || state !== "listening") return;
        const x = resampleTo16k(input, se.rs);
        if (!x.length) return;
        se.chunks.push(x);
        se.total += x.length;

        let sum = 0;
        for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
        const rms = Math.sqrt(sum / x.length);
        // shovqin darajasi jim paytlarda asta-sekin o'lchanadi (sessiyalar orasida saqlanadi)
        if (noiseEst == null) noiseEst = Math.min(rms, 0.02);
        const thr = Math.max(0.012, Math.min(0.05, noiseEst * 2.5));
        if (rms <= thr) noiseEst = noiseEst * 0.95 + rms * 0.05;
        if (rms > thr) {
            se.loud++;
            if (se.loud >= 2) { se.spoke = true; se.segSpeech = true; }
            se.quietSamples = 0;
        } else {
            se.loud = 0;
            if (se.spoke) se.quietSamples += x.length;
        }
        const segLen = se.total - se.segStart;
        if (se.segSpeech && se.quietSamples >= 16000 * PAUSE_MS / 1000 && segLen >= 16000 * MIN_SEG_S) {
            cutSegment(se, se.total - Math.floor(se.quietSamples / 2));        // to'xtash o'rtasidan
        } else if (segLen >= 16000 * MAX_SEG_S) {
            cutSegment(se, se.total);
        }
        if (se.spoke && se.quietSamples >= 16000 * SILENCE_MS / 1000) {
            se.spoke = false;                       // jimlik: joriy oyatni baholaymiz, tinglash davom etadi
            se.quietSamples = 0;
            cutSegment(se, se.total, true);
        }
    }

    // bo'laklar natijasini tartib bilan buferga qo'shish
    function consume(se) {
        if (se.closed) return;
        let added = false;
        while (se.nextIdx < se.texts.length && se.texts[se.nextIdx] != null) {
            const t = se.texts[se.nextIdx++];
            if (t) { se.buf = (se.buf + " " + t).trim(); added = true; }
        }
        if (added) se.chain = se.chain.then(() => advance(se));
        se.chain = se.chain.catch(e => console.warn(e));
        maybeFinalize(se);
        render();
    }

    function nextVerse(v) {          // tartibda keyingi, hali ochilmagan oyat
        const list = versesInOrder();
        const i = list.indexOf(v);
        if (i < 0) return null;
        for (let k = i + 1; k < list.length; k++) if (!passed.has(list[k])) return list[k];
        return null;
    }
    function sp(v) { return v.split("-").map(n => parseInt(n, 10)); }

    /* Buferdagi so'zlar joriy oyatni tugatdimi? Tugatgan bo'lsa — baholab, keyingisiga o'tamiz. */
    async function advance(se) {
        for (let guard = 0; guard < 20; guard++) {
            if (se.closed || !on || !target || !se.buf) return;
            const cur = target, nxt = nextVerse(cur);
            const [s, a] = sp(cur);
            let curText, nxtText = "";
            try {
                curText = await ayahText(s, a);
                if (nxt) { const [s2, a2] = sp(nxt); nxtText = ReciteCore.ayahWords(await ayahText(s2, a2), s2, a2).join(" "); }
            } catch (_) { return; }
            if (se.closed || cur !== target) return;
            const curWords = ReciteCore.ayahWords(curText, s, a);
            const expected = curWords.map(w => [1, w]).concat(nxtText ? nxtText.split(" ").map(w => [2, w]) : []);
            // bufer boshidagi isti'oza/basmala tashlanadi (align ichida; Fotiha 1-oyatidan tashqari)
            const results = ReciteCore.align(expected, se.buf, s, a);
            let lastCur = -1;
            results.forEach((r, i) => { if (r.ayah === 1) lastCur = i; });
            if (lastCur < 0) return;
            const lastStatus = results[lastCur].status;
            const reachedNext = results.some(r => r.ayah === 2 && (r.status === "correct" || r.status === "close"));
            const tooLong = ReciteCore.words(se.buf).length > 2 * (curWords.length + 4);
            // oyat tugadi deb hisoblaymiz: oxirgi so'zi eshitildi yoki keyingi oyat boshlandi.
            // (oxirgi so'z "noto'g'ri" bo'lsa, keyingi oyat boshlanishini kutamiz — adashib, ketma-ket oyatlarni xato deb belgilamaslik uchun)
            const lastHeard = lastStatus === "correct" || lastStatus === "close";
            if (!lastHeard && !reachedNext && !tooLong) return;
            const curHeard = results.slice(0, lastCur + 1).map(r => r.heard).filter(Boolean).join(" ");
            const rest = results.slice(lastCur + 1).map(r => r.heard).filter(Boolean).join(" ");
            const res = ReciteCore.checkAyah(curText, curHeard, s, a, ALLOW_CLOSE);
            res.verse = cur;
            se.buf = rest;
            judge(cur, res, nxt);
        }
    }

    async function finalize(se) {           // uzoq jimlik: joriy oyatni bor bo'yicha baholash
        if (se.closed || !on || !target) return;
        await advance(se);
        if (se.closed || !on || !target || !se.buf) return;
        const cur = target;
        const [s, a] = sp(cur);
        let text;
        try { text = await ayahText(s, a); } catch (_) { return; }
        if (se.closed || cur !== target) return;
        const res = ReciteCore.checkAyah(text, se.buf, s, a, ALLOW_CLOSE);
        res.verse = cur;
        se.buf = "";
        if (res.passed) judge(cur, res, nextVerse(cur));
        else judge(cur, res, cur);          // xato: o'sha oyat qayta o'qiladi
    }
    function finalizeNow() {
        const se = sess;
        if (!se || se.closed || state !== "listening") return;
        se.spoke = false; se.quietSamples = 0;
        cutSegment(se, se.total, true);
    }

    function judge(verse, res, next) {
        if (res.passed) {
            passed.add(verse);
            overlaysOf(verse).forEach(el => el.classList.remove("recite-failed"));
            flash(verse, "recite-ok", 500);
            setTimeout(() => reveal(verse), 450);
            if (lastResult && lastResult.verse === verse) lastResult = null;
        } else {
            overlaysOf(verse).forEach(el => el.classList.add("recite-failed"));
            flash(verse, "recite-bad", 1200);
            lastResult = res;
        }
        target = next;
        markTarget();
        if (!target) { state = "done"; render(); return; }
        render();
        scrollToTarget();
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
        if (sess) { sess.buf = ""; markTarget(); render(); scrollToTarget(); } else listen();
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
                    if (!on) return;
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
        target = verseCode;
        if (lastResult && lastResult.verse === verseCode) lastResult = null;
        listen();
    };

    const _togglePlay = togglePlay;
    togglePlay = function () {
        if (on) { finalizeNow(); return; }    // rejimda qori ovozi o'ynamaydi (mikrofonga tushmasin)
        return _togglePlay.apply(this, arguments);
    };

    const _memorizeResetPage = memorizeResetPage;
    memorizeResetPage = function () {
        passed.clear();
        lastResult = null;
        const r = _memorizeResetPage.apply(this, arguments);
        bookWrapper.querySelectorAll(".overlay.recite-failed").forEach(el => el.classList.remove("recite-failed"));
        if (on) { target = firstUnpassed(); listen(); }
        return r;
    };

    document.addEventListener("keydown", (e) => {
        const t = e.target && e.target.tagName;
        if (t === "INPUT" || t === "SELECT" || t === "TEXTAREA") return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.code === "KeyQ") { e.preventDefault(); toggle(); }
        else if (on && (e.code === "Enter" || e.code === "NumpadEnter")) { e.preventDefault(); finalizeNow(); }
    });
    window.addEventListener("pagehide", () => { if (on) stop(); });

    /* ---------- ишга тушириш ---------- */
    buildUI();
    render();
})();
