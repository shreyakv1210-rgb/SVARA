import dotenv from "dotenv";
import assert from "node:assert/strict";
import { detectLanguage, retrieveKnowledge, runSvaraPipeline } from "./nlp/pipeline.js";

dotenv.config();

async function runOfflineChecks() {
  console.log("--- Offline Language Detection & RAG Checks ---");

  const samples = [
    { text: "How can I apply for a PAN card?", expected: "en" },
    { text: "ನಾನು ಪ್ಯಾನ್ ಕಾರ್ಡ್‌ಗೆ ಹೇಗೆ ಅರ್ಜಿ ಸಲ್ಲಿಸಬಹುದು?", expected: "kn" },
    { text: "छात्रवृत्ति के लिए कौन से दस्तावेज़ चाहिए?", expected: "hi" },
    { text: "வங்கிக் கணக்கு எப்படி திறப்பது?", expected: "ta" },
    { text: "నా దరఖాస్తు స్థితిని ఎలా తనిఖీ చేయాలి?", expected: "te" },
  ];

  for (const sample of samples) {
    const res = await detectLanguage(sample.text, { skipModelFallback: true });
    assert.equal(res.code, sample.expected, `Expected ${sample.expected} for: ${sample.text}`);
    console.log(`PASS detectLanguage [${res.language}]: "${sample.text.slice(0, 35)}..."`);
  }

  // RAG checks
  const panRag = retrieveKnowledge("How can I apply for a PAN card?", "application_process", { service: "PAN card" });
  assert.equal(panRag.hasRelevantMatch, true);
  assert.ok(panRag.sources.length > 0);
  console.log(`PASS RAG PAN query: ${panRag.passages.length} passage(s), source: ${panRag.sources[0].name}`);

  const scholarshipRag = retrieveKnowledge(
    "What documents do I need to apply for a scholarship in Karnataka?",
    "documents_required",
    { scheme: "scholarship", location: "Karnataka" }
  );
  assert.equal(scholarshipRag.hasRelevantMatch, true);
  console.log(`PASS RAG Scholarship query: ${scholarshipRag.passages.length} passage(s)`);

  const unrelatedRag = retrieveKnowledge("What is the weather on Mars tomorrow?", "other", {});
  assert.equal(unrelatedRag.hasRelevantMatch, false);
  console.log("PASS RAG Out-of-scope query correctly returned hasRelevantMatch=false");
}

async function runLiveGeminiChecksIfConfigured() {
  const key = (process.env.GEMINI_API_KEY || "").trim();
  if (!key || key === "your_gemini_api_key_here") {
    console.log("\nSKIP Live Gemini checks: GEMINI_API_KEY is not configured in .env");
    return;
  }

  console.log("\n--- Live Gemini End-to-End Pipeline Checks ---");
  const firstTurn = await runSvaraPipeline({
    inputType: "text",
    text: "ಕರ್ನಾಟಕದಲ್ಲಿ ವಿದ್ಯಾರ್ಥಿವೇತನಕ್ಕೆ ಅರ್ಜಿ ಸಲ್ಲಿಸಲು ಯಾವ ದಾಖಲೆಗಳು ಬೇಕು?",
    preferredLanguage: "auto",
    history: [],
  });
  console.log("Turn 1 (Kannada):", {
    detected: firstTurn.detectedLanguage.language,
    englishTranslation: firstTurn.englishTranslation,
    intent: firstTurn.intent,
    entities: firstTurn.entities,
    sources: firstTurn.sources.map((s) => s.name),
    responseLanguage: firstTurn.responseLanguage.language,
  });

  const followUp = await runSvaraPipeline({
    inputType: "text",
    text: "How can I check its status?",
    preferredLanguage: "hi",
    history: [
      { role: "user", text: firstTurn.originalQuestion, englishText: firstTurn.englishTranslation },
      { role: "assistant", text: firstTurn.finalAnswer, englishText: firstTurn.englishAnswer },
    ],
  });
  console.log("Turn 2 Follow-up (EN->HI):", {
    detected: followUp.detectedLanguage.language,
    englishTranslation: followUp.englishTranslation,
    intent: followUp.intent,
    responseLanguage: followUp.responseLanguage.language,
  });
}

await runOfflineChecks();
await runLiveGeminiChecksIfConfigured();
console.log("\nAll executed checks passed.");
