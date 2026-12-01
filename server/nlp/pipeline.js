import { Type } from "@google/genai";
import {
  ALLOWED_INTENTS,
  SUPPORTED_LANGUAGES,
  getLanguageMeta,
  normalizeLanguageCode,
} from "./languages.js";
import {
  SVARA_SYSTEM_INSTRUCTION,
  createGeminiClient,
  mapGeminiError,
  safeParseJson,
} from "./geminiClient.js";
import { retrieveKnowledge as ragRetrieve } from "../rag/retriever.js";

/**
 * Stage 1: Automatic Language Detection (for typed or transcribed text).
 * Uses deterministic Unicode script analysis for Kannada, Hindi (Devanagari),
 * Tamil, and Telugu, plus English heuristic and Gemini verification when
 * text is transliterated, mixed, or ambiguous.
 */
export async function detectLanguage(text, options = {}) {
  const raw = String(text || "").trim();
  if (!raw) {
    const err = new Error("Please enter or speak a question before sending.");
    err.code = "EMPTY_INPUT";
    err.statusCode = 400;
    throw err;
  }

  // Count characters across supported native scripts & unsupported scripts
  const counts = {
    kn: (raw.match(/[\u0C80-\u0CFF]/g) || []).length,
    hi: (raw.match(/[\u0900-\u097F]/g) || []).length,
    ta: (raw.match(/[\u0B80-\u0BFF]/g) || []).length,
    te: (raw.match(/[\u0C00-\u0C7F]/g) || []).length,
    latin: (raw.match(/[A-Za-z]/g) || []).length,
    otherScript: (
      raw.match(
        /[\u0600-\u06FF\u0980-\u09FF\u0A00-\u0A7F\u0A80-\u0AFF\u0B00-\u0B7F\u0D00-\u0D7F\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/g
      ) || []
    ).length,
  };

  if (
    counts.otherScript > 2 &&
    counts.kn === 0 &&
    counts.hi === 0 &&
    counts.ta === 0 &&
    counts.te === 0 &&
    counts.latin === 0
  ) {
    return {
      code: null,
      language: "Unsupported",
      nativeName: "Unsupported",
      confidence: 0.9,
      uncertain: true,
      supported: false,
      method: "unicode_script",
      message:
        "This language is not currently supported. SVARA supports English, Kannada, Hindi, Tamil, and Telugu.",
    };
  }

  // Check dominant supported Indian script
  const indicEntries = [
    ["kn", counts.kn],
    ["hi", counts.hi],
    ["ta", counts.ta],
    ["te", counts.te],
  ].sort((a, b) => b[1] - a[1]);

  if (indicEntries[0][1] >= 2) {
    const code = indicEntries[0][0];
    const meta = getLanguageMeta(code);
    const totalLetters =
      counts.kn + counts.hi + counts.ta + counts.te + counts.latin;
    const ratio = totalLetters > 0 ? indicEntries[0][1] / totalLetters : 1;

    return {
      code,
      language: meta.name,
      nativeName: meta.nativeName,
      confidence: Number(Math.max(0.85, Math.min(0.99, ratio + 0.15)).toFixed(2)),
      uncertain: indicEntries[0][1] < 3 && counts.latin > 4,
      supported: true,
      method: "unicode_script",
    };
  }

  // Check Latin script: could be English, transliterated Indic (Hinglish/Kanglish), or another Latin language
  const words = raw.split(/\s+/).filter(Boolean);
  if (counts.latin > 0 && !options.skipModelFallback) {
    try {
      const { ai, model } = createGeminiClient();
      const response = await ai.models.generateContent({
        model,
        contents: `Identify the language of this user query: "${raw}".
Supported languages are ONLY: English (en), Kannada (kn), Hindi (hi), Tamil (ta), Telugu (te).
Note: The user may type Hindi/Kannada/Tamil/Telugu in Roman/English letters (transliteration), or another unsupported language like Spanish/French/Malayalam.
Return JSON with:
- languageCode: "en" | "kn" | "hi" | "ta" | "te" | "unsupported"
- detectedName: string (e.g. "English", "Kannada", or the actual language name if unsupported)
- confidence: number between 0 and 1
- uncertain: boolean (true if very short/ambiguous, e.g. 1-2 words or mixed)`,
        config: {
          temperature: 0,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              languageCode: { type: Type.STRING },
              detectedName: { type: Type.STRING },
              confidence: { type: Type.NUMBER },
              uncertain: { type: Type.BOOLEAN },
            },
            required: ["languageCode", "detectedName", "confidence", "uncertain"],
          },
        },
      });

      const parsed = safeParseJson(response.text, "language detection");
      const code = normalizeLanguageCode(parsed.languageCode);

      if (!code || parsed.languageCode === "unsupported") {
        return {
          code: null,
          language: parsed.detectedName || "Unsupported",
          nativeName: parsed.detectedName || "Unsupported",
          confidence: Number(parsed.confidence ?? 0.5),
          uncertain: true,
          supported: false,
          method: "gemini",
          message: `Detected "${parsed.detectedName || "an unsupported language"}". SVARA currently supports English, Kannada, Hindi, Tamil, and Telugu.`,
        };
      }

      const meta = getLanguageMeta(code);
      const conf = Number(parsed.confidence ?? 0.85);
      return {
        code,
        language: meta.name,
        nativeName: meta.nativeName,
        confidence: Number(conf.toFixed(2)),
        uncertain: Boolean(parsed.uncertain) || conf < 0.7 || words.length <= 1,
        supported: true,
        method: "gemini",
      };
    } catch (err) {
      // If Gemini fails only because API key is missing, let pipeline surface MISSING_API_KEY,
      // otherwise fallback cleanly for basic ASCII English.
      if (err?.code === "MISSING_API_KEY" || err?.code === "INVALID_API_KEY") {
        throw err;
      }
    }
  }

  // Fallback heuristic when model isn't used (e.g., offline unit tests)
  if (counts.latin > 0) {
    const meta = getLanguageMeta("en");
    return {
      code: "en",
      language: meta.name,
      nativeName: meta.nativeName,
      confidence: words.length >= 3 ? 0.85 : 0.6,
      uncertain: words.length < 3,
      supported: true,
      method: "latin_heuristic",
    };
  }

  return {
    code: null,
    language: "Uncertain",
    nativeName: "Uncertain",
    confidence: 0.2,
    uncertain: true,
    supported: false,
    method: "fallback",
    message:
      "Could not reliably identify the language. Please select a language or rephrase your question.",
  };
}

/**
 * Stage 2 (Voice input only): Multilingual Speech-to-Text + Audio Language ID.
 * Uses Gemini multimodal audio understanding. Never fabricates transcripts.
 */
export async function transcribeAudio(audioBuffer, mimeType = "audio/webm") {
  if (!audioBuffer || audioBuffer.length === 0) {
    const err = new Error("Recorded audio was empty. Please speak clearly and try again.");
    err.code = "EMPTY_AUDIO";
    err.statusCode = 400;
    throw err;
  }

  try {
    const { ai, model } = createGeminiClient();
    const base64Audio = audioBuffer.toString("base64");

    const response = await ai.models.generateContent({
      model,
      contents: [
        {
          role: "user",
          parts: [
            {
              text: `Listen carefully to the audio recording and transcribe exactly what the speaker said in its original language/script.
Also identify which language was spoken.
Supported languages are: English (en), Kannada (kn), Hindi (hi), Tamil (ta), Telugu (te).
Rules:
- If the audio is silent, noise-only, or unintelligible, set hasSpeech to false and transcript to "".
- Preserve the native script for Kannada, Hindi, Tamil, and Telugu.
- If the speaker uses a language outside those 5, set languageCode to "unsupported" and detectedName to that language name.
- Set uncertain to true if the speech is very short, noisy, or ambiguous.`,
            },
            {
              inlineData: {
                data: base64Audio,
                mimeType: mimeType.split(";")[0] || "audio/webm",
              },
            },
          ],
        },
      ],
      config: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            hasSpeech: { type: Type.BOOLEAN },
            transcript: { type: Type.STRING },
            languageCode: { type: Type.STRING },
            detectedName: { type: Type.STRING },
            confidence: { type: Type.NUMBER },
            uncertain: { type: Type.BOOLEAN },
          },
          required: [
            "hasSpeech",
            "transcript",
            "languageCode",
            "detectedName",
            "confidence",
            "uncertain",
          ],
        },
      },
    });

    const parsed = safeParseJson(response.text, "audio transcription");

    if (!parsed.hasSpeech || !String(parsed.transcript || "").trim()) {
      const err = new Error(
        "No clear speech was detected in your recording. Please try speaking closer to the microphone or type your question."
      );
      err.code = "NO_SPEECH_DETECTED";
      err.statusCode = 422;
      throw err;
    }

    const transcript = String(parsed.transcript).trim();
    const code = normalizeLanguageCode(parsed.languageCode);
    const meta = code ? getLanguageMeta(code) : null;

    return {
      transcript,
      detectedLanguage: meta
        ? {
            code: meta.code,
            language: meta.name,
            nativeName: meta.nativeName,
            confidence: Number((parsed.confidence ?? 0.85).toFixed(2)),
            uncertain:
              Boolean(parsed.uncertain) || Number(parsed.confidence ?? 0.85) < 0.7,
            supported: true,
            method: "gemini_audio",
          }
        : {
            code: null,
            language: parsed.detectedName || "Unsupported",
            nativeName: parsed.detectedName || "Unsupported",
            confidence: Number((parsed.confidence ?? 0.5).toFixed(2)),
            uncertain: true,
            supported: false,
            method: "gemini_audio",
            message: `Detected spoken language "${parsed.detectedName || "Unsupported"}". SVARA supports English, Kannada, Hindi, Tamil, and Telugu.`,
          },
    };
  } catch (err) {
    if (err?.code === "NO_SPEECH_DETECTED" || err?.code === "INVALID_JSON") {
      throw err;
    }
    throw mapGeminiError(err);
  }
}

function formatHistoryText(history = []) {
  if (!Array.isArray(history) || history.length === 0) return "None";
  return history
    .slice(-6)
    .map((m) => `${m.role === "assistant" ? "Assistant" : "User"}: ${m.englishText || m.text || ""}`)
    .join("\n");
}

/**
 * Stage 3: Translate user query to English (internal pivot language),
 * resolving contextual references from prior conversation turns.
 */
export async function translateToEnglish(text, sourceLangCode = "en", history = []) {
  const raw = String(text || "").trim();
  const hasHistory = Array.isArray(history) && history.length > 0;
  if (sourceLangCode === "en" && !hasHistory) {
    return raw;
  }

  try {
    const { ai, model } = createGeminiClient();
    const langName = SUPPORTED_LANGUAGES[sourceLangCode]?.name || "the user's language";
    const response = await ai.models.generateContent({
      model,
      contents: `Translate the following user question from ${langName} into clear, natural English.
If the question is a short follow-up (for example "What documents are required?" or "How do I check status?"), resolve the missing topic using the recent conversation history so the English question is self-contained for search.
Do not answer the question. Return JSON only.

Recent conversation:
${formatHistoryText(history)}

User question: "${raw}"`,
      config: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            englishQuestion: { type: Type.STRING },
          },
          required: ["englishQuestion"],
        },
      },
    });
    const parsed = safeParseJson(response.text, "English translation");
    return String(parsed.englishQuestion || raw).trim();
  } catch (err) {
    throw mapGeminiError(err);
  }
}

/**
 * Stage 4: Classify Intent from the English-translated question.
 */
export async function classifyIntent(englishQuestion, history = []) {
  try {
    const { ai, model } = createGeminiClient();
    const response = await ai.models.generateContent({
      model,
      contents: `Classify the intent of this English user question into EXACTLY ONE of:
${ALLOWED_INTENTS.join(", ")}

Recent conversation:
${formatHistoryText(history)}

English question: "${englishQuestion}"`,
      config: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            intent: { type: Type.STRING, enum: ALLOWED_INTENTS },
          },
          required: ["intent"],
        },
      },
    });
    const parsed = safeParseJson(response.text, "intent classification");
    return ALLOWED_INTENTS.includes(parsed.intent) ? parsed.intent : "other";
  } catch (err) {
    throw mapGeminiError(err);
  }
}

/**
 * Stage 5: Extract structured entities from the English-translated question.
 */
export async function extractEntities(englishQuestion, history = []) {
  try {
    const { ai, model } = createGeminiClient();
    const response = await ai.models.generateContent({
      model,
      contents: `Extract structured entities relevant to public/digital services from this English question (use recent conversation only if the question relies on it). Omit or set null for fields not mentioned.

Recent conversation:
${formatHistoryText(history)}

English question: "${englishQuestion}"`,
      config: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            scheme: { type: Type.STRING, nullable: true },
            service: { type: Type.STRING, nullable: true },
            location: { type: Type.STRING, nullable: true },
            document: { type: Type.STRING, nullable: true },
            applicationType: { type: Type.STRING, nullable: true },
            institution: { type: Type.STRING, nullable: true },
          },
        },
      },
    });
    const parsed = safeParseJson(response.text, "entity extraction");
    return cleanEntities(parsed);
  } catch (err) {
    throw mapGeminiError(err);
  }
}

function cleanEntities(raw = {}) {
  const cleaned = {};
  for (const key of [
    "scheme",
    "service",
    "location",
    "document",
    "applicationType",
    "institution",
  ]) {
    const val = raw?.[key];
    if (typeof val === "string" && val.trim() && val.trim().toLowerCase() !== "null") {
      cleaned[key] = val.trim();
    }
  }
  return cleaned;
}

/**
 * Combined structured NLP analysis helper for quota efficiency inside the pipeline:
 * performs Stage 3 (Translation to English pivot + follow-up resolution),
 * Stage 4 (Intent Classification), and Stage 5 (Entity Extraction) in one validated JSON call.
 */
async function analyzeQuestionPivotAndNlp(text, sourceLangCode, history = []) {
  try {
    const { ai, model } = createGeminiClient();
    const langName = SUPPORTED_LANGUAGES[sourceLangCode]?.name || "the user's language";

    const response = await ai.models.generateContent({
      model,
      contents: `You are an NLP processor for SVARA. Perform three tasks in order on the user's message:
1. englishQuestion: Translate the user's message from ${langName} into clear, natural English. If it is a contextual follow-up (e.g. "What documents are required?" after discussing a scholarship), include the referenced topic from recent conversation so englishQuestion is self-contained.
2. intent: Classify englishQuestion into EXACTLY ONE of: ${ALLOWED_INTENTS.join(", ")}.
3. entities: Extract any present entities (scheme, service, location, document, applicationType, institution). Use null for absent fields.

Recent conversation:
${formatHistoryText(history)}

User input (${langName}): "${text}"`,
      config: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            englishQuestion: { type: Type.STRING },
            intent: { type: Type.STRING, enum: ALLOWED_INTENTS },
            entities: {
              type: Type.OBJECT,
              properties: {
                scheme: { type: Type.STRING, nullable: true },
                service: { type: Type.STRING, nullable: true },
                location: { type: Type.STRING, nullable: true },
                document: { type: Type.STRING, nullable: true },
                applicationType: { type: Type.STRING, nullable: true },
                institution: { type: Type.STRING, nullable: true },
              },
            },
          },
          required: ["englishQuestion", "intent", "entities"],
        },
      },
    });

    const parsed = safeParseJson(response.text, "NLP analysis");
    const englishQuestion = String(parsed.englishQuestion || text).trim();
    const intent = ALLOWED_INTENTS.includes(parsed.intent) ? parsed.intent : "other";
    const entities = cleanEntities(parsed.entities);

    return { englishQuestion, intent, entities };
  } catch (err) {
    throw mapGeminiError(err);
  }
}

/**
 * Stage 6: Retrieve relevant knowledge passages from the local JSON knowledge base.
 */
export function retrieveKnowledge(englishQuestion, intent, entities) {
  return ragRetrieve(englishQuestion, intent, entities);
}

/**
 * Stage 7: Generate an English answer strictly grounded in retrieved RAG passages.
 */
export async function generateAnswer({
  englishQuestion,
  intent,
  entities,
  retrieval,
  history = [],
}) {
  if (!retrieval?.hasRelevantMatch || !retrieval.passages?.length) {
    return "I do not have verified information about that topic in my current knowledge base. I can currently help with Aadhaar services, PAN card applications, government scholarships, DigiLocker and government digital portals, basic banking and UPI safety, digital literacy, online application steps, and common documents.";
  }

  try {
    const { ai, model } = createGeminiClient();
    const contextBlock = retrieval.passages
      .map(
        (p, idx) =>
          `[Passage ${idx + 1}: ${p.title} | Source: ${p.sourceName} (${p.sourceUrl})]\n${p.content}`
      )
      .join("\n\n");

    const response = await ai.models.generateContent({
      model,
      contents: `Answer the user's English question clearly, simply, and step-by-step using ONLY the retrieved knowledge-base passages below.
Do not invent fees, deadlines, eligibility criteria, or website URLs that are not present in the passages. If the user asks about a specific detail not covered in the passages, state that clearly and direct them to the official portal listed in the passages.

Detected intent: ${intent}
Extracted entities: ${JSON.stringify(entities)}

Recent conversation:
${formatHistoryText(history)}

Retrieved Knowledge Base Passages:
${contextBlock}

User Question (English): "${englishQuestion}"`,
      config: {
        systemInstruction: SVARA_SYSTEM_INSTRUCTION,
        temperature: 0.2,
      },
    });

    return String(response.text || "").trim();
  } catch (err) {
    throw mapGeminiError(err);
  }
}

/**
 * Stage 8: Translate the generated English answer into the user's target language.
 */
export async function translateAnswer(englishAnswer, targetLanguageCode = "en") {
  if (targetLanguageCode === "en") {
    return englishAnswer;
  }

  const targetMeta = getLanguageMeta(targetLanguageCode);
  if (!targetMeta) {
    const err = new Error(`Unsupported target language: ${targetLanguageCode}`);
    err.code = "UNSUPPORTED_LANGUAGE";
    err.statusCode = 400;
    throw err;
  }

  try {
    const { ai, model } = createGeminiClient();
    const response = await ai.models.generateContent({
      model,
      contents: `Translate the following helpful assistant answer into simple, natural, respectful ${targetMeta.name} (${targetMeta.nativeName}) using ${targetMeta.name} script.
Preserve all step numbers, official website URLs (keep URLs in Latin characters), and factual details accurately without adding or inventing extra facts.

Answer in English:
${englishAnswer}`,
      config: {
        temperature: 0.1,
      },
    });
    return String(response.text || "").trim();
  } catch (err) {
    throw mapGeminiError(err);
  }
}

/**
 * Combined Stage 7 + Stage 8 helper for quota efficiency:
 * Generates the grounded English answer from RAG passages and translates it to targetLanguageCode
 * in one structured response, preserving both English pivot output and localized output.
 */
async function generateAndTranslateAnswer({
  englishQuestion,
  intent,
  entities,
  retrieval,
  history = [],
  targetLanguageCode = "en",
}) {
  const noMatchMessage =
    "I do not have verified information about that topic in my current knowledge base. I can help with Aadhaar services, PAN card applications, government scholarships, DigiLocker and government digital services, basic banking and UPI safety, digital literacy, online application steps, and common document requirements.";

  if (!retrieval?.hasRelevantMatch || !retrieval.passages?.length) {
    if (targetLanguageCode === "en") {
      return { englishAnswer: noMatchMessage, finalAnswer: noMatchMessage };
    }
    const translated = await translateAnswer(noMatchMessage, targetLanguageCode);
    return { englishAnswer: noMatchMessage, finalAnswer: translated };
  }

  if (targetLanguageCode === "en") {
    const englishAnswer = await generateAnswer({
      englishQuestion,
      intent,
      entities,
      retrieval,
      history,
    });
    return { englishAnswer, finalAnswer: englishAnswer };
  }

  const targetMeta = getLanguageMeta(targetLanguageCode);
  const contextBlock = retrieval.passages
    .map(
      (p, idx) =>
        `[Passage ${idx + 1}: ${p.title} | Source: ${p.sourceName} (${p.sourceUrl})]\n${p.content}`
    )
    .join("\n\n");

  try {
    const { ai, model } = createGeminiClient();
    const response = await ai.models.generateContent({
      model,
      contents: `Using ONLY the retrieved knowledge-base passages below:
1. englishAnswer: Write a clear, simple, step-by-step answer in English grounded strictly in the passages. Never invent fees, deadlines, eligibility rules, or URLs. If a specific detail asked by the user is not in the passages, say so clearly and refer them to the official portal mentioned.
2. localizedAnswer: Translate englishAnswer accurately into simple, natural, respectful ${targetMeta.name} (${targetMeta.nativeName}) in ${targetMeta.name} script. Keep official website URLs unchanged.

Detected intent: ${intent}
Extracted entities: ${JSON.stringify(entities)}

Recent conversation:
${formatHistoryText(history)}

Retrieved Knowledge Base Passages:
${contextBlock}

User Question (English): "${englishQuestion}"`,
      config: {
        systemInstruction: SVARA_SYSTEM_INSTRUCTION,
        temperature: 0.2,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            englishAnswer: { type: Type.STRING },
            localizedAnswer: { type: Type.STRING },
          },
          required: ["englishAnswer", "localizedAnswer"],
        },
      },
    });

    const parsed = safeParseJson(response.text, "answer generation and translation");
    return {
      englishAnswer: String(parsed.englishAnswer || "").trim(),
      finalAnswer: String(parsed.localizedAnswer || "").trim(),
    };
  } catch (err) {
    throw mapGeminiError(err);
  }
}

/**
 * Full end-to-end SVARA NLP Pipeline.
 */
export async function runSvaraPipeline({
  inputType = "text",
  text = "",
  audioBuffer = null,
  audioMimeType = "audio/webm",
  overrideLanguage = null,
  preferredLanguage = "auto",
  history = [],
}) {
  let originalQuestion = String(text || "").trim();
  let transcribedQuestion = null;
  let detectedLanguage = null;

  // Stage 1 & 2: Language Detection + Speech-to-Text (if voice)
  if (inputType === "voice") {
    const stt = await transcribeAudio(audioBuffer, audioMimeType);
    originalQuestion = stt.transcript;
    transcribedQuestion = stt.transcript;
    detectedLanguage = stt.detectedLanguage;
  } else {
    detectedLanguage = await detectLanguage(originalQuestion);
  }

  // Allow user correction of detected language if uncertain or explicitly overridden
  const normalizedOverride = normalizeLanguageCode(overrideLanguage);
  if (normalizedOverride) {
    const meta = getLanguageMeta(normalizedOverride);
    detectedLanguage = {
      code: meta.code,
      language: meta.name,
      nativeName: meta.nativeName,
      confidence: 1,
      uncertain: false,
      supported: true,
      method: "user_corrected",
    };
  }

  if (!detectedLanguage.supported || !detectedLanguage.code) {
    const err = new Error(
      detectedLanguage.message ||
        "This language is not supported. SVARA supports English, Kannada, Hindi, Tamil, and Telugu."
    );
    err.code = "UNSUPPORTED_LANGUAGE";
    err.statusCode = 422;
    err.details = {
      originalQuestion,
      transcribedQuestion,
      detectedLanguage,
    };
    throw err;
  }

  // Determine response language (separate from detected input language)
  const normalizedPreferred =
    preferredLanguage && preferredLanguage !== "auto"
      ? normalizeLanguageCode(preferredLanguage)
      : null;

  if (preferredLanguage && preferredLanguage !== "auto" && !normalizedPreferred) {
    const err = new Error(`Unsupported preferred language: ${preferredLanguage}`);
    err.code = "UNSUPPORTED_LANGUAGE";
    err.statusCode = 400;
    throw err;
  }

  const responseLangCode = normalizedPreferred || detectedLanguage.code;
  const responseLanguage = getLanguageMeta(responseLangCode);

  // Stage 3, 4, 5: English Pivot Translation + Intent Classification + Entity Extraction
  const nlp = await analyzeQuestionPivotAndNlp(
    originalQuestion,
    detectedLanguage.code,
    history
  );

  // Stage 6: Knowledge Base Retrieval (RAG)
  const retrieval = retrieveKnowledge(
    nlp.englishQuestion,
    nlp.intent,
    nlp.entities
  );

  // Stage 7 & 8: Grounded Answer Generation + Translation to Response Language
  const { englishAnswer, finalAnswer } = await generateAndTranslateAnswer({
    englishQuestion: nlp.englishQuestion,
    intent: nlp.intent,
    entities: nlp.entities,
    retrieval,
    history,
    targetLanguageCode: responseLangCode,
  });

  return {
    originalQuestion,
    transcribedQuestion,
    detectedLanguage,
    englishTranslation: nlp.englishQuestion,
    intent: nlp.intent,
    entities: nlp.entities,
    hasRelevantKnowledge: retrieval.hasRelevantMatch,
    sources: retrieval.sources,
    retrievedPassageCount: retrieval.passages.length,
    englishAnswer,
    finalAnswer,
    responseLanguage: {
      code: responseLanguage.code,
      language: responseLanguage.name,
      nativeName: responseLanguage.nativeName,
      bcp47: responseLanguage.bcp47,
      fallbackBcp47: responseLanguage.fallbackBcp47,
    },
  };
}
