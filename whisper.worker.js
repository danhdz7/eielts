// Chấm giọng nói ngay trong máy bằng Whisper tiny (tự host trên eielts.id.vn), chạy ở luồng nền.
import { pipeline, env } from "./transformers.min.js";
const BASE = new URL("./", self.location.href).href;
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = BASE + "models/";
env.useBrowserCache = false;               // Service Worker đã lưu sẵn, không lưu 2 lần
env.backends.onnx.wasm.wasmPaths = BASE;
env.backends.onnx.wasm.numThreads = 1;
// Cloudflare chỉ nhận file ≤ 25 MB nên decoder được cắt làm 2 phần; ghép lại khi tải
const _fetch = self.fetch.bind(self);
self.fetch = async function (u, o) {
  const url = typeof u === "string" ? u : u.url;
  if (/decoder_model_merged_quantized\.onnx(\?|$)/.test(url)) {
    const parts = [];
    for (let i = 0; i < 2; i++) {
      const r = await _fetch(url.replace(/\.onnx(\?.*)?$/, ".onnx.part" + i), o);
      if (!r.ok) return r;
      parts.push(await r.arrayBuffer());
    }
    const blob = new Blob(parts);
    return new Response(blob, { status: 200, headers: { "Content-Type": "application/octet-stream", "Content-Length": String(blob.size) } });
  }
  return _fetch(u, o);
};
let asr = null, loading = null;
function load() {
  if (!loading) loading = pipeline("automatic-speech-recognition", "Xenova/whisper-tiny", { dtype: "q8", device: "wasm" })
    .then(function (p) { asr = p; return p; }, function (e) { loading = null; throw e; });
  return loading;
}
self.onmessage = async function (e) {
  const m = e.data || {};
  try {
    if (m.type === "load") { await load(); self.postMessage({ type: "ready" }); }
    else if (m.type === "asr") {
      await load();
      const out = await asr(m.pcm, { language: "english", task: "transcribe", chunk_length_s: 30, stride_length_s: 5 });
      self.postMessage({ type: "text", id: m.id, text: (out && out.text) || "" });
    }
  } catch (err) {
    self.postMessage({ type: m.type === "load" ? "loaderr" : "err", id: m.id, error: String((err && err.message) || err) });
  }
};
