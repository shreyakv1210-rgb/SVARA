const SUPPORTED_TTS_LANGUAGES = {
  en: {
    code: "en",
    language: "English",
    nativeName: "English",
    bcp47: "en-IN",
    fallbackBcp47: ["en-IN", "en-US", "en-GB", "en-AU", "en"],
  },
  kn: {
    code: "kn",
    language: "Kannada",
    nativeName: "ಕನ್ನಡ",
    bcp47: "kn-IN",
    fallbackBcp47: ["kn-IN", "kn"],
  },
  hi: {
    code: "hi",
    language: "Hindi",
    nativeName: "हिन्दी",
    bcp47: "hi-IN",
    fallbackBcp47: ["hi-IN", "hi"],
  },
  ta: {
    code: "ta",
    language: "Tamil",
    nativeName: "தமிழ்",
    bcp47: "ta-IN",
    fallbackBcp47: ["ta-IN", "ta-SG", "ta-MY", "ta-LK", "ta"],
  },
  te: {
    code: "te",
    language: "Telugu",
    nativeName: "తెలుగు",
    bcp47: "te-IN",
    fallbackBcp47: ["te-IN", "te"],
  },
};

export function getPreferredAudioMimeType() {
  if (typeof MediaRecorder === "undefined") return null;
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
    "audio/ogg",
  ];
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return "";
}

export function isMediaRecorderSupported() {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== "undefined"
  );
}

export function getSpeechRecognitionConstructor() {
  if (typeof window === "undefined") return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

export function isSpeechSynthesisSupported() {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

function normalizeTag(tag) {
  return String(tag || "").trim().replace(/_/g, "-").toLowerCase();
}

function resolveLanguageMeta(responseLanguage) {
  const code = String(responseLanguage?.code || "en").toLowerCase();
  const base = SUPPORTED_TTS_LANGUAGES[code] || SUPPORTED_TTS_LANGUAGES.en;
  return {
    ...base,
    ...responseLanguage,
    code: base.code,
    fallbackBcp47: responseLanguage?.fallbackBcp47 || base.fallbackBcp47,
  };
}

export function prepareTextForTts(text) {
  return String(text || "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

let voicesInitialized = false;

function loadVoices() {
  if (!isSpeechSynthesisSupported()) return Promise.resolve([]);
  const existing = window.speechSynthesis.getVoices();
  if ((existing && existing.length > 0) || voicesInitialized) {
    voicesInitialized = true;
    return Promise.resolve(existing || []);
  }
  return new Promise((resolve) => {
    let resolved = false;
    const finish = () => {
      if (resolved) return;
      resolved = true;
      voicesInitialized = true;
      window.speechSynthesis.removeEventListener("voiceschanged", finish);
      resolve(window.speechSynthesis.getVoices() || []);
    };
    window.speechSynthesis.addEventListener("voiceschanged", finish);
    setTimeout(finish, 650);
  });
}

export function subscribeVoicesChanged(callback) {
  if (!isSpeechSynthesisSupported()) return () => {};
  window.speechSynthesis.addEventListener("voiceschanged", callback);
  return () => {
    window.speechSynthesis.removeEventListener("voiceschanged", callback);
  };
}

export function findMatchingVoice(voices, languageMeta) {
  if (!voices?.length || !languageMeta) return null;
  const code = String(languageMeta.code || "").toLowerCase();
  const tags = (languageMeta.fallbackBcp47 || [languageMeta.bcp47])
    .map(normalizeTag)
    .filter(Boolean);
  const name = String(languageMeta.language || "").toLowerCase();
  const nativeName = String(languageMeta.nativeName || "").toLowerCase();

  // 1. Exact BCP-47 priority match (e.g. kn-IN, hi-IN, ta-IN, te-IN, en-IN)
  for (const tag of tags) {
    const exact = voices.find((v) => normalizeTag(v.lang) === tag);
    if (exact) return exact;
  }

  // 2. Language prefix match (e.g. kn, kn-IN, ta-SG)
  if (code) {
    const prefixMatch = voices.find((v) => {
      const vLang = normalizeTag(v.lang);
      return vLang === code || vLang.startsWith(`${code}-`);
    });
    if (prefixMatch) return prefixMatch;
  }

  // 3. Voice name or native script match (e.g. "Google ಕನ್ನಡ", "Microsoft Heera - Hindi")
  const nameMatch = voices.find((v) => {
    const vName = String(v.name || "").toLowerCase();
    return (name && vName.includes(name)) || (nativeName && vName.includes(nativeName));
  });
  return nameMatch || null;
}

/**
 * Inspects actual browser/device SpeechSynthesis voices across all 5 supported languages.
 */
export async function inspectTtsVoiceAvailability() {
  const supported = isSpeechSynthesisSupported();
  const voices = supported ? await loadVoices() : [];
  const languages = {};

  for (const meta of Object.values(SUPPORTED_TTS_LANGUAGES)) {
    const match = findMatchingVoice(voices, meta);
    languages[meta.code] = {
      code: meta.code,
      language: meta.language,
      nativeName: meta.nativeName,
      bcp47: meta.bcp47,
      browserVoiceAvailable: Boolean(match),
      voiceName: match?.name || null,
      voiceLang: match?.lang || null,
    };
  }

  return {
    speechSynthesisSupported: supported,
    totalDeviceVoices: voices.length,
    languages,
  };
}

// Active playback state (single playback channel to prevent overlapping audio)
let activeEngine = null; // "browser" | "cloud" | null
let activeUtterance = null;
let activeAudio = null;
const activeAbortControllers = new Set();
let playbackToken = 0;
const cloudAudioCache = new Map();

export function stopSpeaking() {
  playbackToken += 1;

  for (const controller of activeAbortControllers) {
    controller.abort();
  }
  activeAbortControllers.clear();

  if (isSpeechSynthesisSupported()) {
    window.speechSynthesis.cancel();
  }
  activeUtterance = null;

  if (activeAudio) {
    activeAudio.onplay = null;
    activeAudio.onpause = null;
    activeAudio.onended = null;
    activeAudio.onerror = null;
    activeAudio.pause();
    try {
      activeAudio.currentTime = 0;
    } catch {
      // Ignore seek errors if metadata wasn't loaded
    }
    activeAudio = null;
  }

  activeEngine = null;
}

export function pauseSpeaking() {
  if (activeEngine === "browser" && isSpeechSynthesisSupported()) {
    if (window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
      window.speechSynthesis.pause();
      return true;
    }
  } else if (activeEngine === "cloud" && activeAudio && !activeAudio.paused) {
    activeAudio.pause();
    return true;
  }
  return false;
}

export function resumeSpeaking() {
  if (activeEngine === "browser" && isSpeechSynthesisSupported()) {
    if (window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
      return true;
    }
  } else if (activeEngine === "cloud" && activeAudio && activeAudio.paused) {
    const playPromise = activeAudio.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(() => {});
    }
    return true;
  }
  return false;
}

function speakWithBrowserVoice(cleanText, langMeta, matchedVoice, token, callbacks) {
  const { onStart, onPause, onResume, onEnd } = callbacks;

  return new Promise((resolve) => {
    let settled = false;
    let started = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (activeUtterance === utterance) {
        activeUtterance = null;
      }
      if (activeEngine === "browser") {
        activeEngine = null;
      }
      resolve(result);
    };

    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.voice = matchedVoice;
    utterance.lang = matchedVoice.lang || langMeta.bcp47;
    utterance.rate = 0.96;
    utterance.pitch = 1;

    // Keep reference alive to prevent Chrome GC from dropping onend
    activeUtterance = utterance;
    activeEngine = "browser";

    utterance.onstart = () => {
      if (token !== playbackToken) return;
      started = true;
      onStart?.({
        engine: "browser",
        voiceName: matchedVoice.name,
        voiceLang: matchedVoice.lang || langMeta.bcp47,
        language: langMeta.language,
      });
    };

    utterance.onpause = () => {
      if (token !== playbackToken) return;
      onPause?.();
    };

    utterance.onresume = () => {
      if (token !== playbackToken) return;
      onResume?.();
    };

    utterance.onend = () => {
      if (token !== playbackToken) {
        finish({ spoken: false, reason: "STOPPED" });
        return;
      }
      onEnd?.();
      finish({
        spoken: true,
        engine: "browser",
        voiceName: matchedVoice.name,
        voiceLang: matchedVoice.lang || langMeta.bcp47,
      });
    };

    utterance.onerror = (event) => {
      if (
        token !== playbackToken ||
        event?.error === "interrupted" ||
        event?.error === "canceled"
      ) {
        onEnd?.();
        finish({ spoken: false, reason: "STOPPED" });
        return;
      }
      finish({
        spoken: false,
        reason: "BROWSER_TTS_FAILED",
        started,
        errorCode: event?.error || "unknown",
      });
    };

    window.speechSynthesis.speak(utterance);
  });
}

function splitTextIntoTtsChunks(text, firstMax = 180, restMax = 360) {
  const clean = String(text || "").trim();
  if (!clean || clean.length <= firstMax + 40) {
    return clean ? [clean] : [];
  }

  const rawSentences = clean
    .split(/(?<!\b\d{1,2})(?<=[.!?।])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks = [];
  let current = "";
  const getLimit = () => (chunks.length === 0 ? firstMax : restMax);

  for (const sentence of rawSentences) {
    const limit = getLimit();
    if (!current) {
      if (sentence.length <= limit) {
        current = sentence;
      } else {
        // Split extra-long single sentences cleanly on clause/word boundaries
        const parts = sentence.split(/(?<=[,;:])\s+/);
        let sub = "";
        for (const part of parts) {
          if (!sub) {
            sub = part;
          } else if (`${sub} ${part}`.length <= getLimit()) {
            sub = `${sub} ${part}`;
          } else {
            chunks.push(sub);
            sub = part;
          }
        }
        current = sub;
      }
      continue;
    }

    if (`${current} ${sentence}`.length <= limit) {
      current = `${current} ${sentence}`;
    } else {
      chunks.push(current);
      current = sentence;
    }
  }

  if (current) {
    chunks.push(current);
  }
  return chunks;
}

async function fetchCloudTtsChunkUrl(chunkText, langMeta, matchedVoice, token) {
  const cacheKey = `${langMeta.code}::${chunkText}`;
  const cached = cloudAudioCache.get(cacheKey);
  if (cached) {
    return { ok: true, objectUrl: cached };
  }

  const controller = new AbortController();
  activeAbortControllers.add(controller);

  let response;
  try {
    response = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: chunkText,
        languageCode: langMeta.code,
      }),
      signal: controller.signal,
    });
  } catch (err) {
    activeAbortControllers.delete(controller);
    if (err?.name === "AbortError" || token !== playbackToken) {
      return { ok: false, reason: "STOPPED" };
    }
    return {
      ok: false,
      reason: "CLOUD_TTS_NETWORK_ERROR",
      message: matchedVoice
        ? `Could not play ${langMeta.language} audio right now. The full response is available in text.`
        : `No ${langMeta.language} voice is installed on this browser/device, and cloud speech synthesis could not be reached. The full response is available in text.`,
    };
  }

  activeAbortControllers.delete(controller);

  if (token !== playbackToken) {
    return { ok: false, reason: "STOPPED" };
  }

  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    const serverMsg = errData?.error ? ` (${errData.error})` : "";
    return {
      ok: false,
      reason: "CLOUD_TTS_FAILED",
      message: matchedVoice
        ? `Browser and cloud speech playback failed for ${langMeta.language}${serverMsg}. Please read the written response.`
        : `No ${langMeta.language} voice is installed on this browser/device, and cloud TTS could not generate audio right now${serverMsg}. The full response is available in text.`,
    };
  }

  const audioBlob = await response.blob();
  if (!audioBlob || audioBlob.size === 0) {
    return {
      ok: false,
      reason: "EMPTY_AUDIO",
      message: `No audio data was generated for ${langMeta.language}. Please read the written response.`,
    };
  }

  const objectUrl = URL.createObjectURL(audioBlob);
  cloudAudioCache.set(cacheKey, objectUrl);
  return { ok: true, objectUrl };
}

function playCloudAudioUrl(objectUrl, langMeta, fallbackNotice, token, { isFirstChunk, onStart, onPause, onResume }) {
  return new Promise((resolve) => {
    let settled = false;
    let started = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (activeAudio === audio) {
        activeAudio = null;
      }
      if (activeEngine === "cloud") {
        activeEngine = null;
      }
      resolve(result);
    };

    const audio = new Audio(objectUrl);
    activeAudio = audio;
    activeEngine = "cloud";

    audio.onplay = () => {
      if (token !== playbackToken) return;
      if (!started) {
        started = true;
        if (isFirstChunk) {
          onStart?.({
            engine: "cloud",
            voiceName: `Cloud ${langMeta.language} Voice`,
            voiceLang: langMeta.bcp47,
            language: langMeta.language,
            notice: fallbackNotice,
          });
        }
      } else {
        onResume?.();
      }
    };

    audio.onpause = () => {
      if (token !== playbackToken || audio.ended) return;
      onPause?.();
    };

    audio.onended = () => {
      if (token !== playbackToken) {
        finish({ spoken: false, reason: "STOPPED" });
        return;
      }
      finish({ spoken: true });
    };

    audio.onerror = () => {
      finish({
        spoken: false,
        reason: "AUDIO_PLAYBACK_ERROR",
        message: `Could not play the generated ${langMeta.language} audio on this device. Please read the written response.`,
      });
    };

    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch((err) => {
        if (token !== playbackToken) {
          finish({ spoken: false, reason: "STOPPED" });
          return;
        }
        if (err?.name === "NotAllowedError") {
          finish({
            spoken: false,
            reason: "AUTOPLAY_BLOCKED",
            message: `${langMeta.language} audio is ready — tap Play to listen.`,
          });
          return;
        }
        finish({
          spoken: false,
          reason: "AUDIO_PLAYBACK_ERROR",
          message: `Could not play ${langMeta.language} audio on this device. Please read the written response.`,
        });
      });
    }
  });
}

async function speakWithCloudTts(cleanText, langMeta, matchedVoice, token, callbacks) {
  const { onStart, onPause, onResume, onEnd, onLoading } = callbacks;
  const chunks = splitTextIntoTtsChunks(cleanText);
  if (chunks.length === 0) {
    return { spoken: false, reason: "EMPTY_TEXT" };
  }

  const fallbackNotice = matchedVoice
    ? `Browser ${langMeta.language} voice was unavailable; playing generated ${langMeta.language} cloud speech.`
    : `No ${langMeta.language} voice found on this browser/device; playing generated ${langMeta.language} cloud speech.`;

  const firstCacheKey = `${langMeta.code}::${chunks[0]}`;
  if (!cloudAudioCache.has(firstCacheKey)) {
    onLoading?.(langMeta);
  }

  const chunkPromises = new Array(chunks.length);
  chunkPromises[0] = fetchCloudTtsChunkUrl(chunks[0], langMeta, matchedVoice, token);

  for (let i = 0; i < chunks.length; i++) {
    if (token !== playbackToken) {
      return { spoken: false, reason: "STOPPED" };
    }

    const chunkResult = await chunkPromises[i];
    if (token !== playbackToken) {
      return { spoken: false, reason: "STOPPED" };
    }

    if (!chunkResult.ok) {
      if (i > 0) {
        onEnd?.();
      }
      return {
        spoken: false,
        reason: chunkResult.reason,
        message:
          i === 0
            ? chunkResult.message
            : `Audio stopped after segment ${i} because the next segment could not be generated. The full response is available in text.`,
      };
    }

    // Prefetch the next chunk in parallel while this chunk plays
    if (i + 1 < chunks.length && !chunkPromises[i + 1]) {
      chunkPromises[i + 1] = fetchCloudTtsChunkUrl(
        chunks[i + 1],
        langMeta,
        matchedVoice,
        token
      );
    }

    const playResult = await playCloudAudioUrl(
      chunkResult.objectUrl,
      langMeta,
      fallbackNotice,
      token,
      { isFirstChunk: i === 0, onStart, onPause, onResume }
    );

    if (!playResult.spoken) {
      if (playResult.reason !== "STOPPED") {
        onEnd?.();
      }
      return playResult;
    }
  }

  onEnd?.();
  return {
    spoken: true,
    engine: "cloud",
    voiceName: `Cloud ${langMeta.language} Voice`,
    voiceLang: langMeta.bcp47,
    notice: fallbackNotice,
  };
}

/**
 * Speaks the final translated answer in its exact response language:
 * 1. Checks browser/device SpeechSynthesis voices for a regional match.
 * 2. If unavailable or if browser TTS fails, falls back to /api/tts cloud speech in the same language.
 * 3. Never restricts output to English or pretends audio played when it could not be generated.
 */
export async function speakAnswer(
  text,
  responseLanguage,
  { onStart, onPause, onResume, onEnd, onError, onLoading } = {}
) {
  const cleanText = prepareTextForTts(text);
  if (!cleanText) {
    return { spoken: false, reason: "EMPTY_TEXT" };
  }

  stopSpeaking();
  const token = playbackToken;
  const langMeta = resolveLanguageMeta(responseLanguage);

  let matchedVoice = null;
  if (isSpeechSynthesisSupported()) {
    const voices = await loadVoices();
    if (token !== playbackToken) {
      return { spoken: false, reason: "STOPPED" };
    }
    matchedVoice = findMatchingVoice(voices, langMeta);

    if (matchedVoice) {
      const browserResult = await speakWithBrowserVoice(
        cleanText,
        langMeta,
        matchedVoice,
        token,
        { onStart, onPause, onResume, onEnd }
      );
      if (browserResult.spoken || browserResult.reason === "STOPPED") {
        return browserResult;
      }
    }
  }

  // Regional browser voice unavailable or failed -> try server-side TTS in the same response language
  const cloudResult = await speakWithCloudTts(
    cleanText,
    langMeta,
    matchedVoice,
    token,
    { onStart, onPause, onResume, onEnd, onLoading }
  );

  if (!cloudResult.spoken && cloudResult.reason !== "STOPPED") {
    onEnd?.();
    if (cloudResult.reason !== "AUTOPLAY_BLOCKED") {
      onError?.(cloudResult);
    }
  }
  return cloudResult;
}
