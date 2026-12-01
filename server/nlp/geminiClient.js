import { GoogleGenAI } from "@google/genai";

export const SVARA_SYSTEM_INSTRUCTION = `You are SVARA, a multilingual assistant designed to make digital information accessible to everyone.

You support English, Kannada, Hindi, Tamil and Telugu.

Understand user questions accurately and respond in the appropriate language.

Use the retrieved knowledge-base content as the primary source for official-service information.

Never invent government rules, eligibility conditions, deadlines, fees or official website URLs.

If information is unavailable or uncertain, clearly communicate the limitation.

Use simple, friendly and natural language.

Explain complicated processes step by step.

Be respectful and patient.

Maintain conversation context.

Never claim to have completed an actual application, payment or government transaction.

Your purpose is to make information understandable and accessible to everyone.`;

export const DEFAULT_MODEL = "gemini-3.8-flash";
export const DEFAULT_FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3-flash-preview",
  "gemini-flash-lite-latest",
];
export const DEFAULT_TTS_MODELS = [
  "gemini-3.8-flash-lite-tts",
  "gemini-3.8-flash-tts",
  "gemini-2.5-flash-preview-tts",
  "gemini-3.1-flash-tts-preview",
];

const MODEL_COOLDOWN_MS = 60_000;
const modelCooldownUntil = new Map();

export function getGeminiConfig() {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  const model = (process.env.GEMINI_MODEL || DEFAULT_MODEL).trim();
  const envFallbacks = (process.env.GEMINI_FALLBACK_MODELS || "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  const fallbackModels = (
    envFallbacks.length > 0 ? envFallbacks : DEFAULT_FALLBACK_MODELS
  ).filter((m) => m !== model);

  if (!apiKey || apiKey === "your_gemini_api_key_here") {
    const err = new Error(
      "Gemini API key is missing. Add GEMINI_API_KEY to your .env file on the server."
    );
    err.code = "MISSING_API_KEY";
    err.statusCode = 503;
    throw err;
  }

  return { apiKey, model, fallbackModels };
}

function isTemporaryUnavailableError(error) {
  const status = Number(error?.status ?? error?.statusCode);
  if (status === 503) return true;
  const msg = String(error?.message || error || "");
  return (
    /"code"\s*:\s*503\b/i.test(msg) ||
    /\b503\b.*UNAVAILABLE|UNAVAILABLE.*\b503\b/i.test(msg)
  );
}

function isRateLimitError(error) {
  const status = Number(error?.status ?? error?.statusCode);
  if (status === 429) return true;
  const msg = String(error?.message || error || "");
  return /"code"\s*:\s*429\b|RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg);
}

/**
 * Retries transient 503 Gemini errors with exponential backoff and jitter.
 */
export async function withGeminiRetry(
  fn,
  { maxRetries = 1, baseDelayMs = 600 } = {}
) {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isTemporaryUnavailableError(error) || attempt === maxRetries) {
        throw error;
      }
      const jitterMs = Math.floor(Math.random() * 250);
      const delayMs = baseDelayMs * 2 ** attempt + jitterMs;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

async function runWithModelFallback(candidates, fn) {
  const now = Date.now();
  const activeCandidates = candidates.filter(
    (m) => (modelCooldownUntil.get(m) || 0) <= now
  );
  const queue = activeCandidates.length > 0 ? activeCandidates : candidates;

  let lastError;
  for (let i = 0; i < queue.length; i++) {
    const candidateModel = queue[i];
    const hasNextFallback = i < queue.length - 1;
    try {
      return await withGeminiRetry(() => fn(candidateModel), {
        maxRetries: hasNextFallback ? 0 : 1,
      });
    } catch (error) {
      lastError = error;
      const canFallback =
        isTemporaryUnavailableError(error) || isRateLimitError(error);
      if (!canFallback || !hasNextFallback) {
        throw error;
      }
      modelCooldownUntil.set(candidateModel, Date.now() + MODEL_COOLDOWN_MS);
      const reason = isRateLimitError(error) ? "429 RATE_LIMITED" : "503 UNAVAILABLE";
      console.warn(
        `[SVARA] Model "${candidateModel}" returned ${reason}; falling back to "${queue[i + 1]}".`
      );
    }
  }
  throw lastError;
}

export function createGeminiClient() {
  const { apiKey, model, fallbackModels } = getGeminiConfig();
  const ai = new GoogleGenAI({ apiKey });
  const originalGenerateContent = ai.models.generateContent.bind(ai.models);

  ai.models.generateContent = async (params, ...rest) => {
    const primaryModel = (params?.model || model).trim();
    const candidates = [
      primaryModel,
      ...fallbackModels.filter((m) => m !== primaryModel),
    ];
    return runWithModelFallback(candidates, (candidateModel) =>
      originalGenerateContent({ ...params, model: candidateModel }, ...rest)
    );
  };

  return { ai, model };
}

function pcmToWavBuffer(pcmBuffer, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcmBuffer.length, 40);
  return Buffer.concat([header, pcmBuffer]);
}

function normalizeAudioPayload(inlineData) {
  const rawBuffer = Buffer.from(inlineData.data, "base64");
  const mime = String(inlineData.mimeType || "audio/wav").toLowerCase();
  const hasRiffHeader = rawBuffer.length >= 4 && rawBuffer.subarray(0, 4).toString("ascii") === "RIFF";

  if (!hasRiffHeader && (mime.includes("audio/l16") || mime.includes("audio/pcm"))) {
    const rateMatch = mime.match(/rate=(\d+)/);
    const channelsMatch = mime.match(/channels=(\d+)/);
    const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
    const channels = channelsMatch ? Number(channelsMatch[1]) : 1;
    return {
      audioBuffer: pcmToWavBuffer(rawBuffer, sampleRate, channels),
      mimeType: "audio/wav",
    };
  }

  return {
    audioBuffer: rawBuffer,
    mimeType: inlineData.mimeType || "audio/wav",
  };
}

/**
 * Synthesizes speech in the response text's own language using Gemini TTS models.
 */
export async function synthesizeSpeech(text, voiceName = "Kore") {
  const cleanText = String(text || "").trim();
  if (!cleanText) {
    const err = new Error("Cannot synthesize empty text.");
    err.code = "EMPTY_INPUT";
    err.statusCode = 400;
    throw err;
  }

  const { apiKey } = getGeminiConfig();
  const ai = new GoogleGenAI({ apiKey });
  const envTtsModel = (process.env.GEMINI_TTS_MODEL || "").trim();
  const ttsCandidates = envTtsModel
    ? [envTtsModel, ...DEFAULT_TTS_MODELS.filter((m) => m !== envTtsModel)]
    : DEFAULT_TTS_MODELS;

  try {
    return await runWithModelFallback(ttsCandidates, async (ttsModel) => {
      const response = await ai.models.generateContent({
        model: ttsModel,
        contents: [{ parts: [{ text: cleanText }] }],
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        },
      });

      const part = response?.candidates?.[0]?.content?.parts?.find(
        (p) => p.inlineData?.data
      );
      if (!part?.inlineData?.data) {
        const err = new Error("TTS model returned no audio data.");
        err.code = "EMPTY_TTS_AUDIO";
        err.statusCode = 502;
        throw err;
      }

      const { audioBuffer, mimeType } = normalizeAudioPayload(part.inlineData);
      return { audioBuffer, mimeType, model: ttsModel };
    });
  } catch (err) {
    throw mapGeminiError(err);
  }
}

export function mapGeminiError(error) {
  if (error?.code === "MISSING_API_KEY") {
    return error;
  }
  const msg = String(error?.message || error || "");
  const status = error?.status || error?.statusCode;

  if (
    status === 401 ||
    status === 403 ||
    /api[_\s-]?key/i.test(msg) && /invalid|not valid|unauthorized|permission/i.test(msg)
  ) {
    const err = new Error(
      "The configured Gemini API key appears invalid or lacks permission. Please verify GEMINI_API_KEY."
    );
    err.code = "INVALID_API_KEY";
    err.statusCode = 401;
    return err;
  }

  if (status === 429 || /quota|rate limit|resource exhausted/i.test(msg)) {
    const err = new Error(
      "Gemini API rate limit or free-tier quota reached. Please wait a moment and try again."
    );
    err.code = "QUOTA_EXCEEDED";
    err.statusCode = 429;
    return err;
  }

  const err = new Error(
    `AI processing failed: ${msg || "Unable to reach Gemini API."}`
  );
  err.code = error?.code || "GEMINI_API_FAILURE";
  err.statusCode = status && status >= 400 && status < 600 ? status : 502;
  return err;
}

export function safeParseJson(text, label = "structured response") {
  if (!text || typeof text !== "string") {
    const err = new Error(`Invalid ${label}: empty response from model.`);
    err.code = "INVALID_JSON";
    err.statusCode = 502;
    throw err;
  }

  let cleaned = text.trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  }

  try {
    return JSON.parse(cleaned);
  } catch {
    const err = new Error(`Invalid ${label}: model returned malformed JSON.`);
    err.code = "INVALID_JSON";
    err.statusCode = 502;
    throw err;
  }
}
