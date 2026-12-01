export const SUPPORTED_LANGUAGES = {
  en: {
    code: "en",
    name: "English",
    nativeName: "English",
    bcp47: "en-IN",
    fallbackBcp47: ["en-IN", "en-US", "en-GB", "en-AU", "en"],
  },
  kn: {
    code: "kn",
    name: "Kannada",
    nativeName: "ಕನ್ನಡ",
    bcp47: "kn-IN",
    fallbackBcp47: ["kn-IN", "kn"],
  },
  hi: {
    code: "hi",
    name: "Hindi",
    nativeName: "हिन्दी",
    bcp47: "hi-IN",
    fallbackBcp47: ["hi-IN", "hi"],
  },
  ta: {
    code: "ta",
    name: "Tamil",
    nativeName: "தமிழ்",
    bcp47: "ta-IN",
    fallbackBcp47: ["ta-IN", "ta-SG", "ta-MY", "ta-LK", "ta"],
  },
  te: {
    code: "te",
    name: "Telugu",
    nativeName: "తెలుగు",
    bcp47: "te-IN",
    fallbackBcp47: ["te-IN", "te"],
  },
};

export const VALID_LANGUAGE_CODES = Object.keys(SUPPORTED_LANGUAGES);

export const ALLOWED_INTENTS = [
  "eligibility_enquiry",
  "documents_required",
  "application_process",
  "status_check",
  "general_information",
  "scholarship_enquiry",
  "banking_guidance",
  "other",
];

export function normalizeLanguageCode(input) {
  if (!input) return null;
  const val = String(input).trim().toLowerCase();
  if (SUPPORTED_LANGUAGES[val]) return val;
  for (const [code, meta] of Object.entries(SUPPORTED_LANGUAGES)) {
    if (
      meta.name.toLowerCase() === val ||
      meta.nativeName.toLowerCase() === val ||
      meta.bcp47.toLowerCase() === val
    ) {
      return code;
    }
  }
  return null;
}

export function getLanguageMeta(code) {
  return SUPPORTED_LANGUAGES[code] || null;
}
