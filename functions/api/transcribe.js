// Chép giọng nói thành chữ cho eIELTS. Chạy trên Cloudflare Pages Functions.
// Nhận âm thanh WAV (16 kHz, mono, 16 bit) trong body, trả về { ok, text, via }.
// Chuỗi: Groq whisper-large-v3-turbo -> Groq whisper-large-v3 -> Workers AI (nếu có binding AI).
// Biến môi trường: GROQ_API_KEY, binding AI (tùy chọn), KV RL (tùy chọn, đếm lượt theo ngày).
const MAX_BYTES = 6000000;          // ~3 phút WAV 16 kHz
const DAY_LIMIT = 600;               // số lượt chép mỗi IP mỗi ngày (chỉ áp khi có KV RL)

function json(o, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

function originOk(request) {
  const o = request.headers.get("origin") || "";
  if (!o) return true;
  return /^https?:\/\/(eielts\.id\.vn|www\.eielts\.id\.vn|[a-z0-9-]+\.pages\.dev|localhost(:\d+)?|127\.0\.0\.1(:\d+)?)$/i.test(o);
}

// Bỏ đoạn Whisper bịa: không có tiếng nói, độ tin cậy thấp, hoặc lặp vòng
function cleanSegments(d) {
  const segs = Array.isArray(d && d.segments) ? d.segments : null;
  if (!segs) return String((d && d.text) || "").trim();
  const keep = [];
  for (const s of segs) {
    const t = String(s.text || "").trim();
    if (!t) continue;
    if (s.no_speech_prob > 0.6 && s.avg_logprob < -0.9) continue;
    if (s.compression_ratio > 2.4) continue;
    if (s.avg_logprob < -1.6) continue;
    keep.push(t);
  }
  return keep.join(" ").replace(/\s+/g, " ").trim();
}

async function groqAsr(env, model, buf, hint) {
  const fd = new FormData();
  fd.append("file", new Blob([buf], { type: "audio/wav" }), "audio.wav");
  fd.append("model", model);
  fd.append("language", "en");
  fd.append("temperature", "0");
  if (hint) fd.append("prompt", "The speaker reads aloud: " + hint + ".");
  fd.append("response_format", "verbose_json");
  const r = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { authorization: "Bearer " + env.GROQ_API_KEY },
    body: fd,
    signal: AbortSignal.timeout(12000)
  });
  if (!r.ok) { const e = new Error("groq"); e.status = r.status; throw e; }
  return cleanSegments(await r.json());
}

function toB64(buf) {
  const u = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}

async function cfAsr(env, buf, hint) {
  const d = await env.AI.run("@cf/openai/whisper-large-v3-turbo", Object.assign({ audio: toB64(buf), language: "en" }, hint ? { initial_prompt: "The speaker reads aloud: " + hint + "." } : {}));
  return String((d && (d.text || (d.result && d.result.text))) || "").trim();
}

async function quota(env, request) {
  if (!env.RL) return true;
  const ip = request.headers.get("cf-connecting-ip") || "x";
  const key = "asr:" + new Date().toISOString().slice(0, 10) + ":" + ip;
  const n = parseInt(await env.RL.get(key) || "0", 10);
  if (n >= DAY_LIMIT) return false;
  await env.RL.put(key, String(n + 1), { expirationTtl: 90000 });
  return true;
}

export async function onRequestPost({ request, env }) {
  if (!env.GROQ_API_KEY && !env.AI) return json({ error: "not_configured" }, 503);
  if (!originOk(request)) return json({ error: "origin" }, 403);
  const len = parseInt(request.headers.get("content-length") || "0", 10);
  if (len > MAX_BYTES) return json({ error: "too_big" }, 413);
  const buf = await request.arrayBuffer();
  if (buf.byteLength < 2000 || buf.byteLength > MAX_BYTES) return json({ error: "bad_audio" }, 400);
  if (!(await quota(env, request))) return json({ error: "quota" }, 429);
  let hint = "";
  try { hint = decodeURIComponent(request.headers.get("x-hint") || "").replace(/[^A-Za-z0-9' -]/g, "").slice(0, 80).trim(); } catch (e) { hint = ""; }
  const tried = [];
  const steps = [];
  if (env.GROQ_API_KEY) {
    steps.push(["groq-turbo", () => groqAsr(env, "whisper-large-v3-turbo", buf, hint)]);
    steps.push(["groq-v3", () => groqAsr(env, "whisper-large-v3", buf, hint)]);
  }
  if (env.AI) steps.push(["cf", () => cfAsr(env, buf, hint)]);
  for (const [id, run] of steps) {
    try {
      const text = await run();
      return json({ ok: true, text, via: id, tried });
    } catch (e) {
      tried.push(id + ":" + (e.status || (e.name === "TimeoutError" ? "timeout" : "err")));
    }
  }
  return json({ error: "upstream", tried }, 502);
}

export function onRequest() { return json({ error: "method" }, 405); }
