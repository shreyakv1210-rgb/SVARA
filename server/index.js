import dotenv from "dotenv";
import express from "express";
import cors from "cors";
import multer from "multer";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { runSvaraPipeline } from "./nlp/pipeline.js";
import { SUPPORTED_LANGUAGES, normalizeLanguageCode } from "./nlp/languages.js";
import { synthesizeSpeech } from "./nlp/geminiClient.js";

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT) || 3001;

app.use(cors());
app.use(express.json({ limit: "2mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB audio cap
  },
});

app.get("/api/health", (req, res) => {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  const keyConfigured = Boolean(apiKey && apiKey !== "your_gemini_api_key_here");
  res.json({
    ok: true,
    service: "SVARA API",
    model: (process.env.GEMINI_MODEL || "gemini-3.8-flash").trim(),
    apiKeyConfigured: keyConfigured,
    supportedLanguages: Object.values(SUPPORTED_LANGUAGES).map((l) => ({
      code: l.code,
      name: l.name,
      nativeName: l.nativeName,
    })),
  });
});

app.post("/api/process-text", async (req, res) => {
  try {
    const {
      text,
      preferredLanguage = "auto",
      overrideLanguage = null,
      history = [],
    } = req.body || {};

    if (!String(text || "").trim()) {
      return res.status(400).json({
        error: "Please type a question before sending.",
        code: "EMPTY_INPUT",
      });
    }

    const result = await runSvaraPipeline({
      inputType: "text",
      text,
      overrideLanguage,
      preferredLanguage,
      history,
    });

    return res.json(result);
  } catch (err) {
    const status = err?.statusCode || 500;
    return res.status(status).json({
      error: err?.message || "Something went wrong while processing your question.",
      code: err?.code || "PROCESSING_ERROR",
      details: err?.details || null,
    });
  }
});

app.post("/api/process-voice", upload.single("audio"), async (req, res) => {
  try {
    if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
      return res.status(400).json({
        error: "No audio recording was received. Please try recording again.",
        code: "EMPTY_AUDIO",
      });
    }

    let history = [];
    if (req.body?.history) {
      try {
        history = JSON.parse(req.body.history);
      } catch {
        history = [];
      }
    }

    const preferredLanguage = req.body?.preferredLanguage || "auto";
    const overrideLanguage = req.body?.overrideLanguage || null;

    const result = await runSvaraPipeline({
      inputType: "voice",
      audioBuffer: req.file.buffer,
      audioMimeType: req.file.mimetype || "audio/webm",
      overrideLanguage,
      preferredLanguage,
      history,
    });

    return res.json(result);
  } catch (err) {
    const status = err?.statusCode || 500;
    return res.status(status).json({
      error: err?.message || "Voice processing failed. Please try again or type your question.",
      code: err?.code || "VOICE_PROCESSING_ERROR",
      details: err?.details || null,
    });
  }
});

app.post("/api/tts", async (req, res) => {
  try {
    const { text, languageCode } = req.body || {};
    const cleanText = String(text || "").trim();
    if (!cleanText) {
      return res.status(400).json({
        error: "No text provided for speech synthesis.",
        code: "EMPTY_INPUT",
      });
    }

    if (languageCode && !normalizeLanguageCode(languageCode)) {
      return res.status(400).json({
        error: `Unsupported language for speech synthesis: ${languageCode}`,
        code: "UNSUPPORTED_LANGUAGE",
      });
    }

    const { audioBuffer, mimeType, model } = await synthesizeSpeech(
      cleanText.slice(0, 4000)
    );
    res.setHeader("Content-Type", mimeType);
    res.setHeader("X-SVARA-TTS-Model", model);
    return res.send(audioBuffer);
  } catch (err) {
    const status = err?.statusCode || 502;
    return res.status(status).json({
      error: err?.message || "Speech synthesis failed on the server.",
      code: err?.code || "TTS_SYNTHESIS_ERROR",
    });
  }
});

// Serve built React frontend in production (single-service deployment)
const clientDistPath = path.resolve(__dirname, "..", "client", "dist");
if (fs.existsSync(clientDistPath)) {
  app.use(express.static(clientDistPath));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/")) return next();
    return res.sendFile(path.join(clientDistPath, "index.html"));
  });
}

app.use((err, req, res, _next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({
      error: "Audio file is too large or invalid. Please keep recordings under 15 MB.",
      code: "AUDIO_UPLOAD_ERROR",
    });
  }
  return res.status(500).json({
    error: "Unexpected server error.",
    code: "INTERNAL_ERROR",
  });
});

app.listen(PORT, () => {
  console.log(`SVARA server running on http://localhost:${PORT}`);
});
