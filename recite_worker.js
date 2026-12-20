/* recite_worker.js — nutqni matnga aylantirish (Whisper, brauzer ichida).
 * Alohida oqimda ishlaydi, sahifa qotib qolmasligi uchun.
 * Model: Qur'on qiroatiga o'rgatilgan Whisper tiny (ONNX).
 * Birinchi marta model yuklanadi va brauzer keshida saqlanadi.
 *
 * Tezlik: encoder (eng og'ir qism) videokartada (WebGPU), decoder protsessorda (WASM).
 * Anvarning kompyuterida sinov: 3 soniyalik bo'lak ~8 s (faqat WASM) → ~2.6 s.
 * WebGPU bo'lmasa, hammasi WASM da ishlaydi. */
import { pipeline, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1";

env.allowLocalModels = false;
env.useBrowserCache = true;

const MODEL_ID = "omartariq612/whisper-tiny-ar-quran-onnx";
let asr = null, loading = null, deviceUsed = "";

async function hasWebGPU() {
    try { return !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch (_) { return false; }
}

async function load() {
    if (asr) return asr;
    if (loading) return loading;
    loading = (async () => {
        const files = {};
        const progress = (p) => {
            if (p.status === "progress" && p.total) {
                files[p.file] = [p.loaded, p.total];
                let a = 0, b = 0;
                Object.values(files).forEach(([l, t]) => { a += l; b += t; });
                postMessage({ type: "progress", loaded: a, total: b });
            }
        };
        const dtype = { encoder_model: "fp32", decoder_model_merged: "q8" };
        const tries = [];
        if (await hasWebGPU()) tries.push(["gpu+wasm", { encoder_model: "webgpu", decoder_model_merged: "wasm" }]);
        tries.push(["wasm", "wasm"]);
        let lastErr = null;
        for (const [name, device] of tries) {
            try {
                const p = await pipeline("automatic-speech-recognition", MODEL_ID, { device, dtype, progress_callback: progress });
                // bir marta "isitib" olamiz: birinchi haqiqiy tekshiruv tez bo'lsin
                await p(new Float32Array(16000), { language: "arabic", task: "transcribe" });
                asr = p;
                deviceUsed = name;
                return asr;
            } catch (e) { lastErr = e; }
        }
        loading = null;
        throw lastErr || new Error("model load failed");
    })();
    return loading;
}

// So'rovlar navbat bilan bajariladi (model bir vaqtda bittasini hisoblaydi)
let chain = Promise.resolve();
onmessage = (e) => {
    const m = e.data || {};
    chain = chain.then(() => handle(m));
};

async function handle(m) {
    try {
        if (m.type === "load") {
            await load();
            postMessage({ type: "ready", device: deviceUsed });
        } else if (m.type === "transcribe") {
            const t0 = performance.now();
            const model = await load();
            const out = await model(m.audio, { language: "arabic", task: "transcribe" });
            postMessage({ type: "text", id: m.id, text: (out && out.text || "").trim(), ms: Math.round(performance.now() - t0) });
        }
    } catch (err) {
        postMessage({ type: "error", id: m.id, message: String(err && err.message || err) });
    }
}
