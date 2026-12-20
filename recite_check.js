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

    const SILENCE_MS = 2000;            // gapdan keyin shuncha jimlik bo'lsa — o'qish tugadi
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
            else if (m.type === "ready") { modelState = "ready"; if (on && state === "loading") listen(); }
            else if (m.type === "text" || m.type === "error") {
                if (m.type === "error" && m.id == null) { modelState = "error"; modelErr = m.message; worker = null; if (on) { state = "error"; lastError = "Моделни юклаб бўлмади. Интернетни текширинг, сўнг «Яна уриниш»ни босинг."; render(); } return; }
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

    /* ---------- ovozni 16 kHz ga o'tkazish ---------- */
    async function toPcm16k(blob) {
        const buf = await blob.arrayBuffer();
        const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        const decoded = await new Ctx(1, 16000, 16000).decodeAudioData(buf);
        const off = new Ctx(1, Math.max(1, Math.ceil(decoded.duration * 16000)), 16000);
        const src = off.createBufferSource();
        src.buffer = decoded; src.connect(off.destination); src.start();
        return (await off.startRendering()).getChannelData(0).slice();
    }

    /* ---------- ҳолат ---------- */
    const passed = new Set();           // to'g'ri o'qilib, ochilgan oyatlar
    let on = false;                     // rejim yoqilganmi
    let state = "idle";                 // idle | listening | checking | error | done
    let target = null;                  // hozir o'qilishi kerak bo'lgan oyat ("002-005")
    let stream = null, actx = null, analyser = null, recorder = null, chunks = [];
    let vadTimer = null, listenToken = 0, lastResult = null, lastError = "";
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
    function pickMime() {
        const list = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
        return list.find(m => window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || "";
    }
    function extFor(t) { return /mp4/.test(t) ? "m4a" : /ogg/.test(t) ? "ogg" : "webm"; }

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
        if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
            showStatus("Бу қурилмада овоз ёзиб бўлмайди (HTTPS ва янги браузер керак)", 4000);
            return false;
        }
        // AudioContext tugma bosilgan zahoti yaratiladi (iPhone'da keyin ruxsat bermaydi)
        try {
            actx = new (window.AudioContext || window.webkitAudioContext)();
            if (actx.state === "suspended") actx.resume().catch(() => { });
        } catch (_) { actx = null; }
        try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        } catch (err) {
            showStatus(err && err.name === "NotAllowedError" ? "Микрофонга рухсат берилмади" : "Микрофон топилмади ёки очилмади", 3500);
            closeMic();
            return false;
        }
        try {
            const src = actx.createMediaStreamSource(stream);
            analyser = actx.createAnalyser();
            analyser.fftSize = 2048;
            src.connect(analyser);
        } catch (_) { analyser = null; }   // jimlikni aniqlab bo'lmasa — «Тугатдим» tugmasi bilan ishlaydi
        return true;
    }
    function closeMic() {
        if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
        if (actx) { try { actx.close(); } catch (_) { } actx = null; }
        analyser = null;
    }

    function stopRecorder(send) {
        clearInterval(vadTimer); vadTimer = null;
        if (!recorder) return;
        const r = recorder;
        recorder = null;
        if (!send) { r.onstop = null; listenToken++; }
        if (r.state !== "inactive") { try { r.stop(); } catch (_) { } }
    }

    /* Bitta oyatni tinglash: gap boshlanib, so'ng SILENCE_MS jim bo'lsa — yuboradi */
    function listen() {
        if (!on || !stream) return;
        stopRecorder(false);
        if (!target) target = firstUnpassed();
        markTarget();
        if (!target) { state = "done"; render(); return; }
        if (modelState !== "ready") {
            if (modelState === "error" || !worker) startModel();
            state = "loading"; render(); return;
        }
        const token = ++listenToken;
        const verse = target;
        chunks = [];
        const mime = pickMime();
        try { recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream); }
        catch (_) { lastError = "Ёзишни бошлаб бўлмади"; state = "error"; render(); return; }
        const rec = recorder;
        rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
        rec.onstop = () => {
            if (token !== listenToken) return;
            const type = rec.mimeType || mime || "audio/webm";
            send(verse, new Blob(chunks, { type }), type);
        };
        rec.start(250);
        state = "listening";
        render();
        scrollToTarget();

        if (!analyser) return;
        const buf = new Float32Array(analyser.fftSize);
        const startAt = Date.now();
        let noise = 0, noiseN = 0, loud = 0, spoke = false, quietSince = 0;
        vadTimer = setInterval(() => {
            if (token !== listenToken) { clearInterval(vadTimer); return; }
            analyser.getFloatTimeDomainData(buf);
            let sum = 0;
            for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
            const rms = Math.sqrt(sum / buf.length);
            const now = Date.now();
            if (now - startAt < 500) { noise += rms; noiseN++; return; }     // shovqin darajasini o'lchash
            const thr = Math.max(0.012, (noiseN ? noise / noiseN : 0) * 2.5);
            if (rms > thr) {
                loud++;
                if (loud >= 3) spoke = true;
                quietSince = 0;
            } else {
                loud = 0;
                if (spoke && !quietSince) quietSince = now;
            }
            if ((spoke && quietSince && now - quietSince >= SILENCE_MS) || now - startAt >= MAX_RECORD_MS) {
                finishNow();
            }
        }, 100);
    }

    function finishNow() {
        if (state !== "listening" || !recorder) return;
        state = "checking";
        render();
        stopRecorder(true);
    }

    async function send(verse, blob, type) {
        if (!on) return;
        if (blob.size < 2000) { lastResult = { passed: false, heard: "" }; listen(); return; }
        state = "checking";
        render();
        const [s, a] = verse.split("-").map(n => parseInt(n, 10));
        let res;
        try {
            const [text, pcm] = await Promise.all([ayahText(s, a), toPcm16k(blob)]);
            const heard = pcm.length < 16000 * 0.3 ? "" : await transcribe(pcm);
            res = ReciteCore.checkAyah(text, heard, s, a, ALLOW_CLOSE);
        } catch (err) {
            if (!on) return;
            lastError = /text/.test(String(err && err.message))
                ? "Оят матнини юклаб бўлмади. Интернетни текширинг, сўнг «Яна уриниш»ни босинг."
                : "Текширишда хатолик бўлди. «Яна уриниш»ни босинг.";
            state = "error";
            render();
            return;
        }
        if (!on || verse !== target) return;      // bu orada boshqa oyat tanlangan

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
        stopRecorder(false);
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
        if (!target) { stopRecorder(false); state = "done"; markTarget(); render(); return; }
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
