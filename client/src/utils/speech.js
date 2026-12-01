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

export function stopSpeaking() {
  if (isSpeechSynthesisSupported()) {
    window.speechSynthesis.cancel();
  }
}

function loadVoices() {
  if (!isSpeechSynthesisSupported()) return Promise.resolve([]);
  const existing = window.speechSynthesis.getVoices();
  if (existing && existing.length > 0) {
    return Promise.resolve(existing);
  }
  return new Promise((resolve) => {
    let resolved = false;
    const finish = () => {
      if (resolved) return;
      resolved = true;
      window.speechSynthesis.removeEventListener("voiceschanged", finish);
      resolve(window.speechSynthesis.getVoices() || []);
    };
    window.speechSynthesis.addEventListener("voiceschanged", finish);
    setTimeout(finish, 400);
  });
}

function findMatchingVoice(voices, languageMeta) {
  if (!voices?.length || !languageMeta) return null;
  const code = languageMeta.code.toLowerCase();
  const bcp = (languageMeta.bcp47 || "").toLowerCase();
  const name = (languageMeta.language || "").toLowerCase();

  // 1. Exact BCP-47 match (e.g. kn-IN, hi-IN, ta-IN, te-IN, en-IN)
  let match = voices.find((v) => v.lang?.toLowerCase() === bcp);
  if (match) return match;

  // 2. Language prefix match (e.g. kn, hi, ta, te, en-US)
  match = voices.find((v) => v.lang?.toLowerCase().startsWith(`${code}-`) || v.lang?.toLowerCase() === code);
  if (match) return match;

  // 3. Voice name match (some browsers label voices like "Google ಕನ್ನಡ" or "Microsoft Heera - Hindi")
  if (name) {
    match = voices.find((v) => v.name?.toLowerCase().includes(name));
    if (match) return match;
  }

  return null;
}

/**
 * Speaks the final translated answer using browser SpeechSynthesis.
 * Prevents overlapping audio and checks whether a suitable regional voice exists.
 */
export async function speakAnswer(text, responseLanguage, { onStart, onEnd, onError } = {}) {
  const cleanText = String(text || "").trim();
  if (!cleanText) {
    return { spoken: false, reason: "EMPTY_TEXT" };
  }

  if (!isSpeechSynthesisSupported()) {
    return {
      spoken: false,
      reason: "UNSUPPORTED_TTS",
      message: "Audio playback is not supported in this browser. Please read the written answer.",
    };
  }

  stopSpeaking();

  const voices = await loadVoices();
  const matchedVoice = findMatchingVoice(voices, responseLanguage);

  // Do not force a mismatched English voice to read Kannada/Hindi/Tamil/Telugu script
  if (!matchedVoice && responseLanguage?.code !== "en") {
    return {
      spoken: false,
      reason: "NO_REGIONAL_VOICE",
      message: `No ${responseLanguage?.language || "regional"} voice is installed on this browser/device. The full answer is shown in text above.`,
    };
  }

  return new Promise((resolve) => {
    const utterance = new SpeechSynthesisUtterance(cleanText);
    if (matchedVoice) {
      utterance.voice = matchedVoice;
      utterance.lang = matchedVoice.lang;
    } else {
      utterance.lang = responseLanguage?.bcp47 || "en-IN";
    }
    utterance.rate = 0.96;
    utterance.pitch = 1;

    utterance.onstart = () => {
      onStart?.();
    };
    utterance.onend = () => {
      onEnd?.();
      resolve({ spoken: true });
    };
    utterance.onerror = (event) => {
      onEnd?.();
      if (event?.error === "interrupted" || event?.error === "canceled") {
        resolve({ spoken: false, reason: "STOPPED" });
        return;
      }
      onError?.(event);
      resolve({
        spoken: false,
        reason: "TTS_ERROR",
        message: "Could not play audio on this device. Please read the written answer above.",
      });
    };

    window.speechSynthesis.speak(utterance);
  });
}
