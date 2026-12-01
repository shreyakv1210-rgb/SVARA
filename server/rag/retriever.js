import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KB_PATH = path.join(__dirname, "knowledgeBase.json");

let cachedKB = null;

function loadKnowledgeBase() {
  if (!cachedKB) {
    const raw = fs.readFileSync(KB_PATH, "utf-8");
    cachedKB = JSON.parse(raw);
  }
  return cachedKB;
}

const STOP_WORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
  "i", "me", "my", "we", "our", "you", "your", "it", "its", "they", "them",
  "in", "on", "at", "to", "for", "of", "with", "by", "from", "about", "as",
  "how", "what", "when", "where", "which", "who", "whom", "why", "can", "could",
  "do", "does", "did", "will", "would", "should", "may", "might", "have", "has",
  "had", "need", "want", "get", "give", "tell", "please", "and", "or", "if",
  "this", "that", "these", "those", "there", "here", "any", "all", "some"
]);

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
}

/**
 * Lightweight RAG retriever over the local JSON knowledge base.
 * Scores documents using keyword matches, phrase matches, content token overlap,
 * intent alignment, and extracted entity hits.
 */
export function retrieveKnowledge(englishQuery, intent = "general_information", entities = {}) {
  const kb = loadKnowledgeBase();
  const queryLower = String(englishQuery || "").toLowerCase();
  const queryTokens = tokenize(englishQuery);

  // Also include entity values as search terms so follow-up context carries forward
  const entityTerms = Object.values(entities || {})
    .filter((v) => typeof v === "string" && v.trim().length > 0)
    .flatMap((v) => tokenize(v));

  const combinedTokens = Array.from(new Set([...queryTokens, ...entityTerms]));

  if (combinedTokens.length === 0) {
    return {
      passages: [],
      sources: [],
      hasRelevantMatch: false,
    };
  }

  const scored = kb.map((doc) => {
    let score = 0;
    const titleLower = doc.title.toLowerCase();
    const categoryLower = doc.category.toLowerCase();
    const contentLower = doc.content.toLowerCase();
    const keywordsLower = doc.keywords.map((k) => k.toLowerCase());

    // Exact phrase match against curated keywords
    for (const kw of keywordsLower) {
      if (queryLower.includes(kw)) {
        score += kw.includes(" ") ? 6 : 4;
      }
      // Check entity strings against keywords
      for (const et of entityTerms) {
        if (kw.includes(et) || et.includes(kw)) {
          score += 3;
        }
      }
    }

    // Token matches across title, category, keywords, and content
    for (const token of combinedTokens) {
      if (titleLower.includes(token)) score += 3;
      if (categoryLower.includes(token)) score += 2.5;
      if (keywordsLower.some((kw) => kw.includes(token))) score += 2.5;
      if (contentLower.includes(token)) score += 1;
    }

    // Intent boost (only if there was already some lexical match)
    if (score > 0 && Array.isArray(doc.intents) && doc.intents.includes(intent)) {
      score += 2;
    }

    return { doc, score };
  });

  scored.sort((a, b) => b.score - a.score);

  // Require a meaningful minimum score so unrelated questions don't get fake RAG matches
  const MIN_SCORE = 3.5;
  const topMatches = scored
    .filter((item) => item.score >= MIN_SCORE)
    .slice(0, 3);

  if (topMatches.length === 0) {
    return {
      passages: [],
      sources: [],
      hasRelevantMatch: false,
    };
  }

  const passages = topMatches.map(({ doc, score }) => ({
    id: doc.id,
    category: doc.category,
    title: doc.title,
    content: doc.content,
    sourceName: doc.sourceName,
    sourceUrl: doc.sourceUrl,
    score: Number(score.toFixed(2)),
  }));

  // Deduplicate source references
  const seenUrls = new Set();
  const sources = [];
  for (const p of passages) {
    if (!seenUrls.has(p.sourceUrl)) {
      seenUrls.add(p.sourceUrl);
      sources.push({
        name: p.sourceName,
        url: p.sourceUrl,
        title: p.title,
      });
    }
  }

  return {
    passages,
    sources,
    hasRelevantMatch: true,
  };
}
