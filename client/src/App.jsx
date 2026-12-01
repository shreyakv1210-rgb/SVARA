import React, { useEffect, useRef, useState } from "react";
import {
  getPreferredAudioMimeType,
  getSpeechRecognitionConstructor,
  inspectTtsVoiceAvailability,
  isMediaRecorderSupported,
  pauseSpeaking,
  resumeSpeaking,
  speakAnswer,
  stopSpeaking,
  subscribeVoicesChanged,
} from "./utils/speech.js";

const LANGUAGE_OPTIONS = [
  { code: "auto", label: "Automatic", nativeLabel: "Automatic" },
  { code: "en", label: "English", nativeLabel: "English" },
  { code: "kn", label: "Kannada", nativeLabel: "ಕನ್ನಡ" },
  { code: "hi", label: "Hindi", nativeLabel: "हिन्दी" },
  { code: "ta", label: "Tamil", nativeLabel: "தமிழ்" },
  { code: "te", label: "Telugu", nativeLabel: "తెలుగు" },
];

const EXAMPLE_QUESTIONS = [
  "How can I apply for a PAN card?",
  "What documents are needed for a scholarship?",
  "How do I open a bank account?",
  "How can I check my application status?",
];

const STORAGE_KEY = "svara_preferred_language";

function BrandMark() {
  return (
    <span className="brand-mark">
      <span className="brand-icon" aria-hidden="true">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M4 12v0M8 8v8M12 5v14M16 8v8M20 12v0" />
        </svg>
      </span>
      <span className="brand-name">SVARA</span>
    </span>
  );
}

function MicIcon() {
  return (
    <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <line x1="12" y1="17" x2="12" y2="22" />
      <line x1="8" y1="22" x2="16" y2="22" />
    </svg>
  );
}

function StopSquareIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx="3" />
    </svg>
  );
}

function AudioControlButtons({
  className,
  ariaLabel,
  isActive,
  audioState,
  isProcessing,
  canPlay,
  onPlay,
  onPause,
  onStop,
}) {
  const isPlaying = isActive && audioState === "playing";
  const isLoading = isActive && audioState === "loading";
  const isPaused = isActive && audioState === "paused";

  return (
    <div className={className} role="group" aria-label={ariaLabel}>
      <button
        type="button"
        className="secondary-btn"
        onClick={onPlay}
        disabled={isProcessing || isPlaying || isLoading || (!canPlay && !isPaused)}
      >
        Play
      </button>
      <button
        type="button"
        className="secondary-btn"
        onClick={onPause}
        disabled={!isPlaying}
      >
        Pause
      </button>
      <button
        type="button"
        className="secondary-btn"
        onClick={onStop}
        disabled={!isActive || audioState === "idle"}
      >
        Stop
      </button>
      {isLoading && (
        <span className="audio-preparing-note" role="status" aria-live="polite">
          Preparing audio…
        </span>
      )}
    </div>
  );
}

export default function App() {
  const [screen, setScreen] = useState("welcome");
  const [preferredLanguage, setPreferredLanguage] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) || "auto";
    } catch {
      return "auto";
    }
  });

  const [messages, setMessages] = useState([]);
  const [textInput, setTextInput] = useState("");
  const [isListening, setIsListening] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [audioState, setAudioState] = useState("idle"); // idle | loading | playing | paused
  const [activeAudioMsgId, setActiveAudioMsgId] = useState(null);
  const [activeVoiceInfo, setActiveVoiceInfo] = useState(null);
  const [voiceAvailability, setVoiceAvailability] = useState(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [voiceNotice, setVoiceNotice] = useState("");
  const [lastPipelineDebug, setLastPipelineDebug] = useState(null);
  const [showDemoDetails, setShowDemoDetails] = useState(false);

  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const audioChunksRef = useRef([]);
  const speechRecRef = useRef(null);
  const recordingSessionRef = useRef(0);
  const isStartingRecordingRef = useRef(false);
  const messagesRef = useRef(messages);
  const messagesEndRef = useRef(null);

  messagesRef.current = messages;

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, preferredLanguage);
    } catch {
      // Ignore storage failures in private browsing
    }
  }, [preferredLanguage]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    let active = true;
    const refreshVoices = () => {
      inspectTtsVoiceAvailability().then((info) => {
        if (active) setVoiceAvailability(info);
      });
    };
    refreshVoices();
    const unsubscribe = subscribeVoicesChanged(refreshVoices);

    return () => {
      active = false;
      unsubscribe();
      stopSpeaking();
      recordingSessionRef.current += 1;
      cleanupMediaRecorder();
      cleanupSpeechRecognition();
    };
  }, []);

  function buildHistoryPayload(currentMessages) {
    return currentMessages.slice(-6).map((m) => ({
      role: m.role,
      text: m.text,
      englishText: m.englishText || m.text,
    }));
  }

  async function playResponseAudio(text, responseLanguage, messageId = null) {
    setVoiceNotice("");
    setActiveAudioMsgId(messageId);
    const result = await speakAnswer(text, responseLanguage, {
      onLoading: () => {
        setAudioState("loading");
        setActiveVoiceInfo(null);
      },
      onStart: (info) => {
        setAudioState("playing");
        setActiveVoiceInfo(info || null);
        if (info?.notice) {
          setVoiceNotice(info.notice);
        }
      },
      onPause: () => setAudioState("paused"),
      onResume: () => setAudioState("playing"),
      onEnd: () => {
        setAudioState("idle");
        setActiveAudioMsgId(null);
      },
      onError: () => {
        setAudioState("idle");
        setActiveAudioMsgId(null);
      },
    });
    if (!result.spoken) {
      setAudioState("idle");
      setActiveAudioMsgId(null);
      if (result.message) {
        setVoiceNotice(result.message);
      }
    }
  }

  function handlePauseAudio() {
    if (pauseSpeaking()) {
      setAudioState("paused");
    }
  }

  function handleResumeAudio() {
    if (resumeSpeaking()) {
      setAudioState("playing");
    }
  }

  function handleStopAudio() {
    stopSpeaking();
    setAudioState("idle");
    setActiveAudioMsgId(null);
    setActiveVoiceInfo(null);
  }

  async function handlePipelineResult(data, existingMessages = messages) {
    setLastPipelineDebug({
      detectedLanguage: data.detectedLanguage,
      englishTranslation: data.englishTranslation,
      intent: data.intent,
      entities: data.entities,
      hasRelevantKnowledge: data.hasRelevantKnowledge,
      sources: data.sources,
      responseLanguage: data.responseLanguage,
    });

    const userMsg = {
      id: `u-${Date.now()}`,
      role: "user",
      text: data.originalQuestion,
      englishText: data.englishTranslation,
      detectedLanguage: data.detectedLanguage,
      isVoice: Boolean(data.transcribedQuestion),
    };

    const assistantMsg = {
      id: `a-${Date.now() + 1}`,
      role: "assistant",
      text: data.finalAnswer,
      englishText: data.englishAnswer,
      responseLanguage: data.responseLanguage,
      sources: data.sources || [],
      hasRelevantKnowledge: data.hasRelevantKnowledge,
    };

    setMessages([...existingMessages, userMsg, assistantMsg]);
    void playResponseAudio(data.finalAnswer, data.responseLanguage, assistantMsg.id);
  }

  async function submitTextQuestion(rawText, { overrideLanguage = null, baseMessages = messages } = {}) {
    const trimmed = String(rawText || "").trim();
    if (!trimmed) {
      setErrorMsg("Please type or speak a question first.");
      return;
    }

    handleStopAudio();
    setErrorMsg("");
    setVoiceNotice("");
    setIsProcessing(true);

    try {
      const response = await fetch("/api/process-text", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: trimmed,
          preferredLanguage,
          overrideLanguage,
          history: buildHistoryPayload(baseMessages),
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || "Unable to process your question right now.");
      }

      setTextInput("");
      await handlePipelineResult(data, baseMessages);
    } catch (err) {
      setErrorMsg(
        err?.message === "Failed to fetch"
          ? "Network error: cannot reach the SVARA server. Check your connection and make sure the server is running."
          : err?.message || "Something went wrong. Please try again."
      );
    } finally {
      setIsProcessing(false);
    }
  }

  async function submitVoiceBlob(blob, mimeType) {
    handleStopAudio();
    setErrorMsg("");
    setVoiceNotice("");
    setIsProcessing(true);

    try {
      const currentMessages = messagesRef.current;
      const formData = new FormData();
      const ext = mimeType.includes("mp4") ? "m4a" : mimeType.includes("ogg") ? "ogg" : "webm";
      formData.append("audio", blob, `recording.${ext}`);
      formData.append("preferredLanguage", preferredLanguage);
      formData.append("history", JSON.stringify(buildHistoryPayload(currentMessages)));

      const response = await fetch("/api/process-voice", {
        method: "POST",
        body: formData,
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || "Unable to process voice recording.");
      }

      await handlePipelineResult(data, currentMessages);
    } catch (err) {
      setErrorMsg(
        err?.message === "Failed to fetch"
          ? "Network error: cannot reach the SVARA server. Please check your connection."
          : err?.message || "Voice processing failed. You can also type your question below."
      );
    } finally {
      setIsProcessing(false);
    }
  }

  function stopMediaStream() {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
  }

  function cleanupMediaRecorder() {
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // Ignore stop errors during cleanup
        }
      }
    }
    audioChunksRef.current = [];
    stopMediaStream();
  }

  function cleanupSpeechRecognition() {
    const rec = speechRecRef.current;
    speechRecRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // Ignore abort errors on already-stopped recognition
      }
    }
  }

  async function startRecording() {
    if (isListening || isProcessing || isStartingRecordingRef.current) return;

    handleStopAudio();
    cleanupMediaRecorder();
    cleanupSpeechRecognition();
    setErrorMsg("");
    setVoiceNotice("");

    const sessionId = ++recordingSessionRef.current;

    if (isMediaRecorderSupported()) {
      isStartingRecordingRef.current = true;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (sessionId !== recordingSessionRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        mediaStreamRef.current = stream;
        stream.getTracks().forEach((track) => {
          track.onended = () => {
            if (mediaRecorderRef.current?.state === "recording") {
              stopRecording();
            }
          };
        });

        const mimeType = getPreferredAudioMimeType();
        const recorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);

        audioChunksRef.current = [];
        recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) {
            audioChunksRef.current.push(event.data);
          }
        };

        recorder.onstop = () => {
          const finalMime = recorder.mimeType || mimeType || "audio/webm";
          const chunks = audioChunksRef.current;
          recorder.ondataavailable = null;
          recorder.onstop = null;
          recorder.onerror = null;
          if (mediaRecorderRef.current === recorder) {
            mediaRecorderRef.current = null;
          }
          audioChunksRef.current = [];
          stopMediaStream();
          setIsListening(false);

          const blob = new Blob(chunks, { type: finalMime });
          if (blob.size < 400) {
            setErrorMsg("Recording was too short or silent. Please tap the microphone and speak clearly.");
            return;
          }
          submitVoiceBlob(blob, finalMime);
        };

        recorder.onerror = () => {
          recorder.ondataavailable = null;
          recorder.onstop = null;
          recorder.onerror = null;
          if (mediaRecorderRef.current === recorder) {
            mediaRecorderRef.current = null;
          }
          audioChunksRef.current = [];
          stopMediaStream();
          setIsListening(false);
          setErrorMsg("Audio recording failed. Please try again or type your question below.");
        };

        mediaRecorderRef.current = recorder;
        recorder.start();
        setIsListening(true);
        return;
      } catch (err) {
        cleanupMediaRecorder();
        setIsListening(false);
        if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
          setErrorMsg("Microphone permission was denied. Please allow microphone access in your browser settings or type your question below.");
          return;
        }
        if (err?.name === "NotFoundError") {
          setErrorMsg("No microphone was found on this device. You can type your question below.");
          return;
        }
        setErrorMsg("Could not start audio recording. You can type your question below.");
        return;
      } finally {
        isStartingRecordingRef.current = false;
      }
    }

    // Supported fallback only if MediaRecorder is unavailable
    const SpeechRec = getSpeechRecognitionConstructor();
    if (!SpeechRec) {
      setErrorMsg("Voice recording is not supported in this browser. Please type your question below.");
      return;
    }

    try {
      const rec = new SpeechRec();
      const langMap = {
        auto: "en-IN",
        en: "en-IN",
        kn: "kn-IN",
        hi: "hi-IN",
        ta: "ta-IN",
        te: "te-IN",
      };
      rec.lang = langMap[preferredLanguage] || "en-IN";
      rec.interimResults = false;
      rec.maxAlternatives = 1;

      const releaseRec = () => {
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        if (speechRecRef.current === rec) {
          speechRecRef.current = null;
        }
        setIsListening(false);
      };

      rec.onresult = (event) => {
        const transcript = event.results?.[0]?.[0]?.transcript || "";
        releaseRec();
        if (transcript.trim()) {
          submitTextQuestion(transcript, {
            overrideLanguage: preferredLanguage !== "auto" ? preferredLanguage : null,
            baseMessages: messagesRef.current,
          });
        } else {
          setErrorMsg("Could not hear speech clearly. Please try again or type your question.");
        }
      };

      rec.onerror = (event) => {
        releaseRec();
        if (event.error === "not-allowed") {
          setErrorMsg("Microphone permission denied. Please enable microphone access or type your question.");
        } else if (event.error !== "aborted") {
          setErrorMsg("Speech recognition could not complete. Please type your question below.");
        }
      };

      rec.onend = () => {
        releaseRec();
      };

      speechRecRef.current = rec;
      rec.start();
      setIsListening(true);
      setVoiceNotice(
        "Using browser speech fallback for the selected language because MediaRecorder is unavailable."
      );
    } catch {
      cleanupSpeechRecognition();
      setIsListening(false);
      setErrorMsg("Voice input is unavailable in this browser. Please type your question below.");
    }
  }

  function stopRecording() {
    recordingSessionRef.current += 1;
    setIsListening(false);
    if (mediaRecorderRef.current) {
      if (mediaRecorderRef.current.state !== "inactive") {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          cleanupMediaRecorder();
        }
      } else {
        cleanupMediaRecorder();
      }
    } else if (speechRecRef.current) {
      try {
        speechRecRef.current.stop();
      } catch {
        cleanupSpeechRecognition();
      }
    }
  }

  function handleMicTap() {
    if (isProcessing) return;
    if (isListening) {
      stopRecording();
    } else {
      startRecording();
    }
  }

  function handleClearConversation() {
    recordingSessionRef.current += 1;
    setIsListening(false);
    cleanupMediaRecorder();
    cleanupSpeechRecognition();
    handleStopAudio();
    setMessages([]);
    setErrorMsg("");
    setVoiceNotice("");
    setLastPipelineDebug(null);
  }

  function handleCorrectInputLanguage(messageIndex, newLangCode) {
    if (!newLangCode) return;
    const targetUserMsg = messages[messageIndex];
    if (!targetUserMsg) return;
    const priorMessages = messages.slice(0, messageIndex);
    submitTextQuestion(targetUserMsg.text, {
      overrideLanguage: newLangCode,
      baseMessages: priorMessages,
    });
  }

  // SCREEN 1: WELCOME SCREEN
  if (screen === "welcome") {
    return (
      <main className="welcome-page">
        <section className="welcome-card" aria-label="Welcome to SVARA">
          <BrandMark />
          <p className="welcome-tagline">Every voice deserves to be understood.</p>
          <p className="welcome-description">
            Speak naturally. Ask questions. Get information in the language you understand.
          </p>

          <div className="welcome-lang-box">
            <span className="welcome-lang-label">Preferred response language (optional)</span>
            <div className="lang-pills" role="group" aria-label="Preferred language">
              {LANGUAGE_OPTIONS.map((opt) => (
                <button
                  key={opt.code}
                  type="button"
                  className={`lang-pill ${preferredLanguage === opt.code ? "active" : ""}`}
                  onClick={() => setPreferredLanguage(opt.code)}
                  aria-pressed={preferredLanguage === opt.code}
                >
                  {opt.nativeLabel}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            className="start-btn"
            onClick={() => setScreen("assistant")}
          >
            Start Talking
          </button>
        </section>
      </main>
    );
  }

  // SCREEN 2: ASSISTANT SCREEN
  const latestAssistantMsg = [...messages].reverse().find((m) => m.role === "assistant");

  let voiceStatusText = "Tap the microphone and speak";
  let voiceSubText = "Supports English, ಕನ್ನಡ, हिन्दी, தமிழ், తెలుగు";

  if (isListening) {
    voiceStatusText = "Listening… tap again when finished";
    voiceSubText = "Speak naturally in your preferred language";
  } else if (isProcessing) {
    voiceStatusText = "Understanding and finding verified answers…";
    voiceSubText = "Please wait a moment";
  } else if (audioState === "loading") {
    voiceStatusText = "Preparing audio…";
    voiceSubText = "Generating speech in the response language";
  } else if (audioState === "playing") {
    voiceStatusText = `Speaking answer${activeVoiceInfo?.language ? ` in ${activeVoiceInfo.language}` : ""}…`;
    voiceSubText = activeVoiceInfo?.voiceName
      ? `Voice: ${activeVoiceInfo.voiceName}`
      : "Use Pause or Stop anytime";
  } else if (audioState === "paused") {
    voiceStatusText = "Audio paused";
    voiceSubText = "Tap Play to resume or Stop to cancel";
  }

  return (
    <div className="assistant-page">
      <header className="assistant-header">
        <button
          type="button"
          className="header-brand-btn"
          onClick={() => {
            recordingSessionRef.current += 1;
            setIsListening(false);
            cleanupMediaRecorder();
            cleanupSpeechRecognition();
            handleStopAudio();
            setScreen("welcome");
          }}
          aria-label="SVARA Home"
        >
          <BrandMark />
        </button>

        <div className="header-controls">
          <label htmlFor="pref-lang-select" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden" }}>
            Preferred response language
          </label>
          <select
            id="pref-lang-select"
            className="lang-select"
            value={preferredLanguage}
            onChange={(e) => setPreferredLanguage(e.target.value)}
            aria-label="Preferred response language"
          >
            {LANGUAGE_OPTIONS.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.code === "auto" ? "Language: Automatic" : `${opt.nativeLabel} (${opt.label})`}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="clear-btn"
            onClick={handleClearConversation}
            disabled={messages.length === 0 && !errorMsg}
          >
            Clear
          </button>
        </div>
      </header>

      <section className="voice-hub" aria-label="Voice controls">
        <button
          type="button"
          className={`mic-button ${isListening ? "listening" : ""} ${isProcessing ? "processing" : ""}`}
          onClick={handleMicTap}
          disabled={isProcessing}
          aria-label={isListening ? "Stop listening" : "Start speaking"}
        >
          {isListening ? <StopSquareIcon /> : <MicIcon />}
        </button>

        <p className="voice-status" aria-live="polite">{voiceStatusText}</p>
        <p className="voice-substatus">{voiceSubText}</p>

        {(latestAssistantMsg || audioState !== "idle") && (
          <AudioControlButtons
            className="audio-controls-bar"
            ariaLabel="Audio playback controls"
            isActive={audioState !== "idle"}
            audioState={audioState}
            isProcessing={isProcessing}
            canPlay={Boolean(latestAssistantMsg)}
            onPlay={() => {
              if (audioState === "paused") {
                handleResumeAudio();
              } else if (latestAssistantMsg) {
                playResponseAudio(
                  latestAssistantMsg.text,
                  latestAssistantMsg.responseLanguage,
                  latestAssistantMsg.id
                );
              }
            }}
            onPause={handlePauseAudio}
            onStop={handleStopAudio}
          />
        )}

        {voiceAvailability && (
          <div className="voice-availability-strip" aria-label="Text-to-speech voice availability">
            {Object.values(voiceAvailability.languages).map((item) => (
              <span
                key={item.code}
                className={`voice-chip ${item.browserVoiceAvailable ? "device" : "cloud"}`}
                title={
                  item.browserVoiceAvailable
                    ? `${item.language}: Device voice (${item.voiceName})`
                    : `${item.language}: No device voice installed — uses cloud TTS fallback`
                }
              >
                {item.nativeName}: {item.browserVoiceAvailable ? "Device voice" : "Cloud TTS"}
              </span>
            ))}
          </div>
        )}
      </section>

      {errorMsg && (
        <div className="banner banner-error" role="alert">
          {errorMsg}
        </div>
      )}

      {voiceNotice && (
        <div className="banner banner-info" role="status">
          {voiceNotice}
        </div>
      )}

      <main className="conversation-area" aria-label="Conversation">
        {messages.length === 0 ? (
          <div className="empty-state">
            <p className="empty-state-title">Try asking an example question:</p>
            <div className="examples-grid">
              {EXAMPLE_QUESTIONS.map((q) => (
                <button
                  key={q}
                  type="button"
                  className="example-btn"
                  disabled={isProcessing || isListening}
                  onClick={() => submitTextQuestion(q)}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg, idx) => (
            <article
              key={msg.id}
              className={`turn-card ${msg.role === "user" ? "turn-user" : "turn-assistant"}`}
            >
              <div className="turn-meta">
                <span className="turn-role">
                  {msg.role === "user"
                    ? msg.isVoice
                      ? "You (Voice)"
                      : "You"
                    : "SVARA"}
                </span>

                {msg.role === "user" && msg.detectedLanguage?.language && (
                  <span className="detected-badge">
                    Detected language: {msg.detectedLanguage.language}
                    {msg.detectedLanguage.uncertain ? " (Uncertain)" : ""}
                  </span>
                )}

                {msg.role === "assistant" && msg.responseLanguage?.nativeName && (
                  <span className="detected-badge">
                    {msg.responseLanguage.nativeName}
                  </span>
                )}
              </div>

              <p className="turn-text">{msg.text}</p>

              {msg.role === "user" && msg.detectedLanguage?.uncertain && (
                <div className="uncertain-row">
                  <span>Not the right language?</span>
                  <select
                    className="correct-lang-select"
                    defaultValue=""
                    onChange={(e) => handleCorrectInputLanguage(idx, e.target.value)}
                    aria-label="Correct detected language"
                    disabled={isProcessing}
                  >
                    <option value="" disabled>
                      Choose language…
                    </option>
                    {LANGUAGE_OPTIONS.filter((l) => l.code !== "auto").map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label} ({l.nativeLabel})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {msg.role === "assistant" && msg.sources?.length > 0 && (
                <div className="sources-box">
                  <p className="sources-label">Verified sources:</p>
                  <ul className="sources-list">
                    {msg.sources.map((src) => (
                      <li key={src.url}>
                        <a href={src.url} target="_blank" rel="noopener noreferrer">
                          {src.name}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {msg.role === "assistant" && (
                <AudioControlButtons
                  className="turn-actions"
                  ariaLabel="Message audio controls"
                  isActive={activeAudioMsgId === msg.id}
                  audioState={audioState}
                  isProcessing={isProcessing}
                  canPlay={true}
                  onPlay={() => {
                    if (activeAudioMsgId === msg.id && audioState === "paused") {
                      handleResumeAudio();
                    } else {
                      playResponseAudio(msg.text, msg.responseLanguage, msg.id);
                    }
                  }}
                  onPause={handlePauseAudio}
                  onStop={handleStopAudio}
                />
              )}
            </article>
          ))
        )}
        <div ref={messagesEndRef} />
      </main>

      <form
        className="text-input-form"
        onSubmit={(e) => {
          e.preventDefault();
          submitTextQuestion(textInput);
        }}
      >
        <input
          type="text"
          className="text-input"
          value={textInput}
          onChange={(e) => setTextInput(e.target.value)}
          placeholder="Or type your question here…"
          disabled={isProcessing || isListening}
          aria-label="Type your question"
        />
        <button
          type="submit"
          className="send-btn"
          disabled={isProcessing || isListening || !textInput.trim()}
        >
          Send
        </button>
      </form>

      {lastPipelineDebug && (
        <footer className="demo-footer">
          <button
            type="button"
            className="demo-toggle"
            onClick={() => setShowDemoDetails((v) => !v)}
          >
            {showDemoDetails ? "Hide NLP pipeline details" : "Show NLP pipeline details (demo)"}
          </button>
          {showDemoDetails && (
            <div className="demo-panel">
              <strong>Latest NLP &amp; RAG Pipeline Output</strong>
              <pre>{JSON.stringify(lastPipelineDebug, null, 2)}</pre>
            </div>
          )}
        </footer>
      )}
    </div>
  );
}
