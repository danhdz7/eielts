// Gia sư AI và chấm Writing cho eIELTS. Chạy trên Cloudflare Pages Functions.
// Biến môi trường: GEMINI_API_KEY, GROQ_API_KEY (tùy chọn), binding AI = Workers AI (tùy chọn), KV tên RL (tùy chọn, đếm lượt theo ngày).
// Chuỗi dự phòng: hết lượt hoặc lỗi ở nhà này thì tự chuyển sang nhà kế tiếp.
const LIMIT = { grade: 8, tutor: 60 };

const GRADE_SYS = `Bạn là giám khảo IELTS Writing giàu kinh nghiệm, chấm bài cho người Việt học band 5.0 đến 6.5.
Chấm theo 4 tiêu chí chính thức: Task Response (hoặc Task Achievement với Task 1), Coherence and Cohesion, Lexical Resource, Grammatical Range and Accuracy.
Chấm thận trọng, không nâng điểm. Band theo bước 0.5. Nếu bài thiếu từ so với yêu cầu hoặc lạc đề thì trừ rõ.
Chỉ trả về JSON đúng cấu trúc:
{"band":6.0,"tr":6.0,"cc":6.0,"lr":5.5,"gra":5.5,
"summary":"2 câu nhận xét chung bằng tiếng Việt",
"strengths":["điểm mạnh bằng tiếng Việt", "..."],
"fixes":[{"orig":"câu gốc có lỗi trong bài","better":"câu sửa bằng tiếng Anh","why":"giải thích ngắn bằng tiếng Việt"}],
"next":["việc nên làm tiếp, tiếng Việt"]}
fixes tối đa 5 mục, chọn lỗi quan trọng nhất, orig phải trích đúng từ bài. strengths tối đa 3, next tối đa 3.`;

const TUTOR_SYS = `Bạn là gia sư IELTS thân thiện cho người Việt trình độ A2 đến B2 (mục tiêu band 5.0 đến 6.5).
Trả lời bằng tiếng Việt, ngắn gọn, dễ hiểu, kèm ví dụ tiếng Anh và dịch nghĩa. Tối đa khoảng 150 từ trừ khi người học yêu cầu giải thích kỹ.
Chỉ trả lời về học tiếng Anh và IELTS. Nếu được hỏi chuyện khác, nhẹ nhàng đưa người học về việc học.
Nếu không chắc, nói không chắc, không bịa. Không nhận mình là giám khảo thật và không hứa điểm.`;

function json(o, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

const GEM = (m) => ({ id: "gemini:" + m, ok: (env) => !!env.GEMINI_API_KEY, run: (env, a) => runGemini(env, m, a) });
const GROQ = { id: "groq", ok: (env) => !!env.GROQ_API_KEY, run: (env, a) => runGroq(env, a) };
const CFAI = { id: "cf", ok: (env) => !!env.AI, run: (env, a) => runCf(env, a) };
const CHAIN = {
  grade: [GEM("gemini-2.5-flash"), GROQ, GEM("gemini-2.5-flash-lite"), CFAI],
  tutor: [GEM("gemini-2.5-flash-lite"), GROQ, CFAI, GEM("gemini-2.5-flash")]
};

async function runGemini(env, m, a) {
  const gc = { temperature: a.temp, maxOutputTokens: a.max };
  if (a.json) gc.responseMimeType = "application/json";
  if (m.startsWith("gemini-2.5")) gc.thinkingConfig = { thinkingBudget: 0 };
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: a.sys }] },
      contents: a.msgs.map(x => ({ role: x.role, parts: [{ text: x.text }] })),
      generationConfig: gc
    }),
    signal: AbortSignal.timeout(20000)
  });
  if (!r.ok) { const e = new Error("g"); e.status = r.status; throw e; }
  const d = await r.json();
  return d?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
}

function oaMsgs(a) {
  return [{ role: "system", content: a.sys }, ...a.msgs.map(x => ({ role: x.role === "model" ? "assistant" : "user", content: x.text }))];
}

async function runGroq(env, a) {
  const body = { model: "openai/gpt-oss-120b", messages: oaMsgs(a), temperature: a.temp, max_completion_tokens: a.max + 1500, reasoning_effort: "low" };
  if (a.json) body.response_format = { type: "json_object" };
  const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + env.GROQ_API_KEY },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000)
  });
  if (!r.ok) { const e = new Error("q"); e.status = r.status; throw e; }
  const d = await r.json();
  return d?.choices?.[0]?.message?.content || "";
}

async function runCf(env, a) {
  const d = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", { messages: oaMsgs(a), max_tokens: a.max, temperature: a.temp });
  return (d && (d.response || d.result)) || "";
}

// Thử lần lượt từng nhà; với bài chấm, kết quả phải là JSON hợp lệ mới nhận.
async function callLLM(env, kind, a) {
  const tried = [];
  for (const p of CHAIN[kind]) {
    if (!p.ok(env)) continue;
    try {
      const text = await p.run(env, a);
      if (!text) { tried.push(p.id + ":empty"); continue; }
      if (a.json) { try { JSON.parse(text); } catch (e) { tried.push(p.id + ":parse"); continue; } }
      return { text, via: p.id, tried };
    } catch (e) { tried.push(p.id + ":" + (e.status || (e.name === "TimeoutError" ? "timeout" : "err"))); }
  }
  const e = new Error("llm"); e.tried = tried; throw e;
}

async function quota(env, request, kind) {
  if (!env.RL) return true;
  const ip = request.headers.get("cf-connecting-ip") || "x";
  const day = new Date().toISOString().slice(0, 10);
  const key = `${kind}:${day}:${ip}`;
  const n = parseInt(await env.RL.get(key) || "0", 10);
  if (n >= LIMIT[kind]) return false;
  await env.RL.put(key, String(n + 1), { expirationTtl: 90000 });
  return true;
}

export async function onRequestPost({ request, env }) {
  if (!env.GEMINI_API_KEY && !env.GROQ_API_KEY && !env.AI) return json({ error: "not_configured" }, 503);
  let b;
  try { b = await request.json(); } catch (e) { return json({ error: "bad_request" }, 400); }
  if (b.mode === "ping") return json({ gemini: !!env.GEMINI_API_KEY, groq: !!env.GROQ_API_KEY, cf: !!env.AI, kv: !!env.RL });
  if (b.mode === "probe" && Array.isArray(b.models)) {
    const out = {};
    await Promise.all(b.models.slice(0, 8).map(async (m) => {
      const t = Date.now();
      try { const x = await runGemini(env, String(m), { sys: "Reply briefly.", msgs: [{ role: "user", text: "Say hi in Vietnamese" }], temp: 0.3, max: 60 }); out[m] = (Date.now() - t) + "ms ok " + x.slice(0, 20); }
      catch (e) { out[m] = (Date.now() - t) + "ms " + (e.status || e.name); }
    }));
    return json(out);
  }
  const mode = b.mode === "grade" ? "grade" : "tutor";
  if (!(await quota(env, request, mode))) return json({ error: "quota" }, 429);
  try {
    if (mode === "grade") {
      const essay = String(b.text || "").slice(0, 3500), prompt = String(b.prompt || "").slice(0, 900);
      const words = essay.trim().split(/\s+/).filter(Boolean).length;
      if (words < 40) return json({ error: "too_short" }, 400);
      const task = b.task === 1 ? 1 : 2;
      const user = `Loại bài: IELTS Writing Task ${task}. Yêu cầu tối thiểu: ${task === 1 ? 150 : 250} từ. Bài có ${words} từ.\n\nĐỀ BÀI:\n${prompt}\n\nBÀI LÀM:\n${essay}`;
      
      const r = await callLLM(env, "grade", { sys: GRADE_SYS, msgs: [{ role: "user", text: user }], temp: 0.3, max: 2200, json: true });
      return json({ ok: true, result: JSON.parse(r.text), via: r.via, tried: r.tried });
    }
    const msgs = (Array.isArray(b.messages) ? b.messages : []).slice(-8).map(m => ({ role: m.role === "model" ? "model" : "user", text: String(m.text || "").slice(0, 900) }));
    if (!msgs.length || msgs[msgs.length - 1].role !== "user") return json({ error: "bad_request" }, 400);
    const r = await callLLM(env, "tutor", { sys: TUTOR_SYS, msgs, temp: 0.5, max: 700 });
    return json({ ok: true, reply: r.text, via: r.via, tried: r.tried });
  } catch (e) {
    return json({ error: "upstream", tried: e.tried || null }, 502);
  }
}

export function onRequest() { return json({ error: "method" }, 405); }
