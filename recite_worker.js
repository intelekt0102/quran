/* recite_worker.js — nutqni matnga aylantirish (Whisper, brauzer ichida).
 * Alohida oqimda ishlaydi, sahifa qotib qolmasligi uchun.
 * Model: Qur'on qiroatiga o'rgatilgan Whisper tiny (ONNX).
 * Birinchi marta model yuklanadi va brauzer keshida saqlanadi. */
import { pipeline, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1";

env.allowLocalModels = false;
env.useBrowserCache = true;

const MODEL_ID = "omartariq612/whisper-tiny-ar-quran-onnx";
let asr = null, loading = null, deviceUsed = "";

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
        // WASM + q8: hamma brauzerda ishlaydi; sinovda WebGPU dan sezilarli tez emas edi
        const tries = [["wasm", { encoder_model: "fp32", decoder_model_merged: "q8" }]];
        let lastErr = null;
        for (const [device, dtype] of tries) {
            try {
                asr = await pipeline("automatic-speech-recognition", MODEL_ID, { device, dtype, progress_callback: progress });
                deviceUsed = device;
                return asr;
            } catch (e) { lastErr = e; asr = null; }
        }
        loading = null;
        throw lastErr || new Error("model load failed");
    })();
    return loading;
}

onmessage = async (e) => {
    const m = e.data || {};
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
};
