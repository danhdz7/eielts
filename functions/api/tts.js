// Đọc trực tiếp bằng giọng AI cho câu chưa có bản thu sẵn (câu gia sư AI trả lời, câu người dùng tự nhập).
// GET /api/tts?t=<câu>&v=f|m  ->  âm thanh WAV. Câu đã đọc được lưu ở bộ nhớ đệm Cloudflare nên lần sau phát ngay.
// Chuỗi: Groq Orpheus -> Workers AI Deepgram Aura 2 -> Aura 1. Biến môi trường: GROQ_API_KEY, binding AI (tùy chọn), KV RL (tùy chọn).
const MAX_CHARS = 900;
const DAY_LIMIT = 1500;   // lượt đọc mới mỗi IP mỗi ngày (chỉ áp khi có KV RL; câu đã có trong bộ nhớ đệm không tính)

function json(o, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
function originOk(request) {
  const o = request.headers.get("origin") || request.headers.get("referer") || "";
  if (!o) return true;
  return /^https?:\/\/(eielts\.id\.vn|www\.eielts\.id\.vn|[a-z0-9-]+\.pages\.dev|localhost(:\d+)?|127\.0\.0\.1(:\d+)?)(\/|$)/i.test(o);
}
async function underLimit(request, env) {
  if (!env.RL) return true;
  const ip = request.headers.get("cf-connecting-ip") || "x";
  const key = "tts:" + new Date().toISOString().slice(0, 10) + ":" + ip;
  const n = parseInt(await env.RL.get(key) || "0", 10);
  if (n >= DAY_LIMIT) return false;
  await env.RL.put(key, String(n + 1), { expirationTtl: 90000 });
  return true;
}
async function viaGroq(env, text, male) {
  if (!env.GROQ_API_KEY) throw new Error("no groq");
  const r = await fetch("https://api.groq.com/openai/v1/audio/speech", {
    method: "POST",
    headers: { "authorization": "Bearer " + env.GROQ_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ model: "canopylabs/orpheus-v1-english", voice: male ? "troy" : "hannah", input: text, response_format: "wav" })
  });
  if (!r.ok) throw new Error("groq " + r.status);
  return { body: await r.arrayBuffer(), type: "audio/wav", via: "groq" };
}
async function viaCf(env, model, text) {
  if (!env.AI) throw new Error("no ai");
  const r = await env.AI.run(model, { text }, { returnRawResponse: true });
  if (!r || (r.status && r.status >= 400)) throw new Error("cf " + (r && r.status));
  const ct = (r.headers && r.headers.get("content-type")) || "audio/mpeg";
  return { body: await r.arrayBuffer(), type: ct, via: model };
}
export async function onRequestGet({ request, env, waitUntil }) {
  if (!originOk(request)) return json({ ok: false, error: "origin" }, 403);
  const url = new URL(request.url);
  const text = String(url.searchParams.get("t") || "").replace(/\s+/g, " ").trim().slice(0, MAX_CHARS);
  const male = url.searchParams.get("v") === "m";
  if (!text || !/[a-z]/i.test(text)) return json({ ok: false, error: "empty" }, 400);
  const cache = caches.default;
  const key = new Request(url.origin + "/api/tts?v=" + (male ? "m" : "f") + "&t=" + encodeURIComponent(text.toLowerCase()), { method: "GET" });
  const hit = await cache.match(key);
  if (hit) return hit;
  if (!(await underLimit(request, env))) return json({ ok: false, error: "limit" }, 429);
  const tries = [() => viaGroq(env, text, male), () => viaCf(env, "@cf/deepgram/aura-2-en", text), () => viaCf(env, "@cf/deepgram/aura-1", text)];
  const errs = [];
  for (const t of tries) {
    try {
      const a = await t();
      if (!a.body || a.body.byteLength < 200) throw new Error("short");
      const res = new Response(a.body, { headers: { "content-type": a.type, "cache-control": "public, max-age=31536000, immutable", "x-tts": a.via } });
      waitUntil(cache.put(key, res.clone()));
      return res;
    } catch (e) { errs.push(String(e.message || e)); }
  }
  return json({ ok: false, error: "tts", tried: errs }, 503);
}
export function onRequest() { return json({ error: "method" }, 405); }
