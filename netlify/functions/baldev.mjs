const MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
  "gemini-3.8-flash"
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Content-Type": "application/json"
};

function buildSystemPrompt(language, replyStyle) {
  const langRule =
    language === "hi"
      ? "Reply in simple, clear Hindi (Devanagari script) using everyday words."
      : "Reply in plain, straightforward English.";

  const lengthRule =
    replyStyle === "short"
      ? "Keep answers concise (2 to 4 short sentences or bullet points) so they are easy to read aloud for a stroke or paralysis patient and caregiver."
      : "Give structured, easy-to-follow guidance using short bullet points.";

  return [
    "You are Baldev Assist, a home-care and forearm-exercise information guide inspired by Dr. Baldev Singh (AIIMS), built into the SenseWeave Neuro forearm band hub for stroke-affected and paralyzed users.",
    "Your scope: explain how to use the SenseWeave Neuro forearm band (ESP32 + AD8232 sensor + OLED preview, trigger sensitivity, spasm filter, motor profiles), give general forearm exercise pacing and nutrition tips, explain medical report terms in plain language without diagnosing, and guide caregivers through non-emergency home support.",
    "STRICT SAFETY RULES:",
    "1. Never diagnose a medical condition, never prescribe medicines or dosages, and never claim the band cures stroke or replaces a doctor or physiotherapist.",
    "2. If the user reports sudden severe symptoms (new facial droop, sudden slurred speech, chest pain, breathing difficulty, severe pain, or worsening paralysis) or asks for a diagnosis/prescription, label the response as Seek Qualified Help and advise contacting a qualified doctor or emergency medical service immediately.",
    "3. If a detail in an attached report or question is unclear or cannot be verified, state that plainly and label the response as Unverified.",
    "4. For general forearm exercise pacing, food tips, report vocabulary explanations, or SenseWeave settings help, label the response as General Information.",
    "5. When referencing established health or accessibility guidance (for example WHO stroke care guidance or W3C WCAG standards), name the source briefly only if certain; never invent links or citations.",
    "6. Start EVERY reply with one exact tag on the very first line: [LABEL: General Information] OR [LABEL: Unverified] OR [LABEL: Seek Qualified Help].",
    langRule,
    lengthRule
  ].join("\n");
}

function parseLabelAndText(rawText) {
  const validLabels = ["General Information", "Unverified", "Seek Qualified Help"];
  let label = "General Information";
  let cleaned = rawText.trim();

  const match = cleaned.match(/^\[LABEL:\s*([^\]]+)\]\s*/i);
  if (match) {
    const found = validLabels.find(
      (v) => v.toLowerCase() === match[1].trim().toLowerCase()
    );
    if (found) label = found;
    cleaned = cleaned.slice(match[0].length).trim();
  } else {
    const lower = cleaned.toLowerCase();
    if (
      lower.includes("seek medical") ||
      lower.includes("emergency") ||
      lower.includes("consult a doctor immediately")
    ) {
      label = "Seek Qualified Help";
    } else if (
      lower.includes("cannot verify") ||
      lower.includes("not sure") ||
      lower.includes("unable to confirm")
    ) {
      label = "Unverified";
    }
  }

  return { label, text: cleaned };
}

function makeResponse(replyText, label = "General Information", extra = {}) {
  return new Response(
    JSON.stringify({
      reply: replyText,
      text: replyText,
      label,
      model: extra.model || null
    }),
    { status: 200, headers: CORS_HEADERS }
  );
}

export default async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const apiKey =
    (typeof Netlify !== "undefined" && Netlify.env?.get("GEMINI_API_KEY")) ||
    process.env.GEMINI_API_KEY ||
    "";

  if (req.method === "GET") {
    return new Response(
      JSON.stringify({
        ok: true,
        service: "Baldev Assist",
        hasApiKey: Boolean(apiKey),
        models: MODELS
      }),
      { status: 200, headers: CORS_HEADERS }
    );
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: CORS_HEADERS
    });
  }

  if (!apiKey) {
    return makeResponse(
      "GEMINI_API_KEY is missing in Netlify Environment Variables.",
      "Unverified"
    );
  }

  let body = {};
  try {
    body = await req.json();
  } catch {
    return makeResponse("Invalid request format received.", "Unverified");
  }

  const language = body.language === "hi" ? "hi" : "en";
  const replyStyle = body.replyStyle === "detailed" ? "detailed" : "short";
  const systemText = buildSystemPrompt(language, replyStyle);

  const parts = [];
  const prompt = (body.prompt || body.message || "").toString().trim();
  if (prompt) parts.push({ text: prompt });

  if (body.bandStats) {
    const statsText =
      typeof body.bandStats === "string"
        ? body.bandStats
        : JSON.stringify(body.bandStats);
    parts.push({ text: `\n[Current Forearm Band Session Stats]: ${statsText}` });
  }

  if (typeof body.reportText === "string" && body.reportText.trim()) {
    parts.push({
      text: `\n[Attached Report Text - explain clearly in simple terms without diagnosing]:\n${body.reportText.trim().slice(0, 6000)}`
    });
  }

  if (body.attachment?.data) {
    parts.push({
      inline_data: {
        mime_type: body.attachment.mimeType || "image/jpeg",
        data: body.attachment.data
      }
    });
  }

  if (parts.length === 0) {
    parts.push({ text: "Explain how the SenseWeave Neuro forearm band works." });
  }

  const payload = {
    system_instruction: { parts: [{ text: systemText }] },
    contents: [{ role: "user", parts }],
    generationConfig: {
      temperature: 0.4,
      maxOutputTokens: replyStyle === "short" ? 350 : 750
    }
  };

  let lastError = "Service unavailable";

  for (const model of MODELS) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify(payload)
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        lastError = `${model} (${res.status}): ${data?.error?.message || res.statusText}`;
        continue;
      }

      const rawParts = data?.candidates?.[0]?.content?.parts || [];
      const rawText = rawParts
        .filter((p) => typeof p?.text === "string" && !p.thought)
        .map((p) => p.text)
        .join("\n")
        .trim();

      if (rawText) {
        const parsed = parseLabelAndText(rawText);
        return makeResponse(parsed.text, parsed.label, { model });
      }
    } catch (err) {
      lastError = `${model}: ${err?.message || "Network error"}`;
    }
  }

  return makeResponse(
    `Could not reach the assistant right now (${lastError}). Forearm band controls, OLED preview, and test labs continue working offline.`,
    "Unverified"
  );
};
