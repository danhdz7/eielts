// Gia sư AI và chấm Writing cho eIELTS. Chạy trên Cloudflare Pages Functions.
// Biến môi trường: GEMINI_API_KEY (bắt buộc), GEMINI_MODEL (tùy chọn), KV tên RL (tùy chọn, để đếm lượt theo ngày).
const MODELS = ["gemini-2.5-flash-lite","gemini-2.5-flash","gemini-3.1-flash-lite"];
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

async function callGemini(env, body) {
  const list = [env.GEMINI_MODEL, ...MODELS].filter(Boolean);
  let last = null;
  for (const m of list) {
    let r;
    try {
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
        body: JSON.stringify(m.startsWith("gemini-2.5") ? { ...body, generationConfig: { ...body.generationConfig, thinkingConfig: { thinkingBudget: 0 } } } : body),
        signal: AbortSignal.timeout(20000)
      });
    } catch (err) { last = { status: 504, model: m, err: String(err && err.name) }; continue; }
    if (r.ok) {
      const d = await r.json();
      const t = d?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
      if (t) return { text: t, model: m };
      last = { status: 502 };
      continue;
    }
    last = { status: r.status, model: m, msg: (await r.text().catch(() => "")).slice(0, 160) };
    if (r.status !== 404 && r.status !== 429 && r.status < 500) break; // lỗi khóa hoặc yêu cầu, không thử tiếp
  }
  const e = new Error("gemini"); e.status = last && last.status || 502; e.detail = last; throw e;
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
  if (!env.GEMINI_API_KEY) return json({ error: "not_configured" }, 503);
  let b;
  try { b = await request.json(); } catch (e) { return json({ error: "bad_request" }, 400); }
  if (b.mode === "ping") {
    try {
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=50", { headers: { "x-goog-api-key": env.GEMINI_API_KEY }, signal: AbortSignal.timeout(8000) });
      const t = await r.text();
      return json({ st: r.status, keyLen: env.GEMINI_API_KEY.length, names: (t.match(/models\/[a-z0-9.\-]+/g) || []).slice(0, 40), head: r.ok ? "" : t.slice(0, 200) });
    } catch (e) { return json({ ping: "fail", name: String(e && e.name), msg: String(e && e.message).slice(0, 120) }); }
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
      const r = await callGemini(env, {
        systemInstruction: { parts: [{ text: GRADE_SYS }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: { temperature: 0.3, responseMimeType: "application/json", maxOutputTokens: 2200 }
      });
      let out; try { out = JSON.parse(r.text); } catch (e) { return json({ error: "parse" }, 502); }
      return json({ ok: true, result: out });
    }
    const msgs = (Array.isArray(b.messages) ? b.messages : []).slice(-8).map(m => ({ role: m.role === "model" ? "model" : "user", parts: [{ text: String(m.text || "").slice(0, 900) }] }));
    if (!msgs.length || msgs[msgs.length - 1].role !== "user") return json({ error: "bad_request" }, 400);
    const r = await callGemini(env, {
      systemInstruction: { parts: [{ text: TUTOR_SYS }] },
      contents: msgs,
      generationConfig: { temperature: 0.5, maxOutputTokens: 700 }
    });
    return json({ ok: true, reply: r.text });
  } catch (e) {
    return json({ error: "upstream", status: e.status || 502, detail: e.detail || null }, 502);
  }
}

export function onRequest() { return json({ error: "method" }, 405); }
