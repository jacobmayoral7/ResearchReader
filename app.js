// ---------- Setup ----------
pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

// Enables "Add to Home Screen" installability and offline use.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(err => console.error("SW registration failed:", err));
  });
}

const DB_NAME = "read-aloud-db";
const DB_VERSION = 3;
const STORE = "documents";
const FOLDER_STORE = "folders";
const FILE_STORE = "files"; // the original PDFs, for showing pictures and pages

let db = null;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const database = req.result;
      if (!database.objectStoreNames.contains(STORE)) {
        database.createObjectStore(STORE, { keyPath: "id" });
      }
      if (!database.objectStoreNames.contains(FOLDER_STORE)) {
        database.createObjectStore(FOLDER_STORE, { keyPath: "id" });
      }
      if (!database.objectStoreNames.contains(FILE_STORE)) {
        database.createObjectStore(FILE_STORE, { keyPath: "id" });
      }
    };
    // An older copy of the app open in another window holds up the upgrade.
    req.onblocked = () => alert("Close any other Read Aloud windows or tabs to finish updating.");
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
}

function dbPut(doc) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(doc);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function dbGetAll() {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbPutFile(id, blob) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FILE_STORE, "readwrite");
    tx.objectStore(FILE_STORE).put({ id, blob });
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

function dbGetFile(id) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(FILE_STORE, "readonly").objectStore(FILE_STORE).get(id);
    req.onsuccess = () => resolve(req.result?.blob || null);
    req.onerror = () => reject(req.error);
  });
}

function dbDelete(id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE, FILE_STORE], "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.objectStore(FILE_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function dbPutFolder(folder) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FOLDER_STORE, "readwrite");
    tx.objectStore(FOLDER_STORE).put(folder);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function dbGetAllFolders() {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FOLDER_STORE, "readonly");
    const req = tx.objectStore(FOLDER_STORE).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbDeleteFolder(id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FOLDER_STORE, "readwrite");
    tx.objectStore(FOLDER_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ---------- State ----------
const state = {
  docs: [],
  folders: [],
  currentFolderId: null, // null = viewing the top-level library
  chapterStarts: new Map(), // sentenceIndex -> chapter, for the open document
  voiceFallbackTried: false,
  recovering: false,
  currentDoc: null,
  idx: 0,
  isPlaying: false,
  voices: [],
};

const els = {};
[
  "library-view", "reader-view", "file-input", "upload-progress",
  "upload-progress-fill", "empty-state", "doc-grid", "back-btn",
  "reader-title", "reading-pane", "progress-text", "reader-progress-fill",
  "play-btn", "stop-btn", "prev-btn", "next-btn", "rate-slider", "rate-value",
  "pitch-slider", "pitch-value", "voice-select", "theme-toggle", "theme-toggle-2",
  "font-inc", "font-dec", "skip-parens", "skip-extras", "skip-cites",
  "url-form", "url-input", "url-status",
  "folders-bar", "folder-back-btn", "library-title",
  "chapter-bar", "chapter-select", "chapter-prev", "chapter-next", "chapter-only", "speech-notice",
  "back15-btn", "fwd15-btn", "skip-refs", "sleep-select", "sleep-left",
  "pron-btn", "pron-dialog", "pron-form", "pron-from", "pron-to", "pron-list",
  "settings-btn", "settings-dialog", "pitch-setting", "player-note",
  "voice-offer", "voice-offer-text", "voice-offer-bar", "voice-offer-fill", "voice-download", "voice-later",
].forEach(id => { els[id] = document.getElementById(id); });

// ---------- Theme ----------
function initTheme() {
  const saved = localStorage.getItem("ra-theme");
  if (saved) document.documentElement.setAttribute("data-theme", saved);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute("data-theme") ||
    (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const next = current === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem("ra-theme", next);
}

els["theme-toggle"].addEventListener("click", toggleTheme);
els["theme-toggle-2"].addEventListener("click", toggleTheme);

// ---------- Font size ----------
function changeFontSize(delta) {
  const root = document.documentElement;
  const current = parseInt(getComputedStyle(root).getPropertyValue("--reading-font-size")) || 20;
  const next = Math.min(32, Math.max(14, current + delta));
  root.style.setProperty("--reading-font-size", next + "px");
  localStorage.setItem("ra-font-size", next);
}
els["font-inc"].addEventListener("click", () => changeFontSize(2));
els["font-dec"].addEventListener("click", () => changeFontSize(-2));

function initFontSize() {
  const saved = localStorage.getItem("ra-font-size");
  if (saved) document.documentElement.style.setProperty("--reading-font-size", saved + "px");
}

// ---------- Sentence splitting ----------
// Common academic abbreviations whose periods shouldn't be treated as sentence
// endings (otherwise "et al." or "p." would wrongly split the sentence).
const ABBREVIATIONS = [
  "et al.", "e.g.", "i.e.", "cf.", "vs.", "approx.", "Fig.", "Eq.", "No.",
  "Vol.", "pp.", "p.", "Dr.", "Mr.", "Mrs.", "Ms.", "Prof.", "Inc.", "Ltd.",
  "Jr.", "Sr.", "St.", "etc.",
];
const SENTENCE_SPLIT_PLACEHOLDER = "";

function splitSentences(text) {
  let masked = text;

  // Protect decimal points, including leading-dot stats notation (p < .001, d = .62),
  // from being mistaken for sentence-ending periods.
  masked = masked.replace(/(\d)\.(\d)/g, `$1${SENTENCE_SPLIT_PLACEHOLDER}$2`);
  masked = masked.replace(/([\s(=<>])\.(\d)/g, `$1${SENTENCE_SPLIT_PLACEHOLDER}$2`);

  ABBREVIATIONS.forEach(abbr => {
    const escaped = abbr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Whole-word and case-sensitive: otherwise "St." matches the end of "last."
    // and "p." the end of "step.", gluing separate sentences together.
    const re = new RegExp("\\b" + escaped, "g");
    masked = masked.replace(re, m => m.replace(/\./g, SENTENCE_SPLIT_PLACEHOLDER));
  });

  const matches = masked.match(/[^.!?]+[.!?]+(\s+|$)|[^.!?]+$/g);
  if (!matches) return [];
  const unmask = new RegExp(SENTENCE_SPLIT_PLACEHOLDER, "g");
  return matches.map(s => s.replace(unmask, ".").trim()).filter(Boolean);
}

// Removes parenthetical asides (inline stats like "(r = .05, d = .2)", citations
// like "(Smith et al., 2020)") and bracketed citation markers (like "[12]" or
// "[12,13]") from text before it's spoken. Display text is left untouched.
function stripCitationsAndAsides(text) {
  let result = text;
  let prev;
  // Loop so nested groups like "(F(1, 243) = 12.4, p < .001)" fully strip
  // (each pass only removes the innermost, unnested group).
  do {
    prev = result;
    result = result.replace(/\([^()]*\)/g, "");
  } while (result !== prev);
  do {
    prev = result;
    result = result.replace(/\[[^\[\]]*\]/g, "");
  } while (result !== prev);

  return result
    .replace(/\s+([,.;:!?])(?!\d)/g, "$1") // don't touch decimals like "< .001"
    .replace(/\s{2,}/g, " ")
    .trim();
}

// ---------- PDF extraction ----------
// Groups a page's text items into lines using their y-position, tracking each
// line's font size (for heading detection) and boldness.
function groupItemsIntoLines(items, pageNum) {
  const lines = [];
  let current = null;
  let lastY = null;
  let lastEndX = null;
  const Y_TOL = 2;

  items.forEach(item => {
    const str = item.str;
    if (!str || !str.trim()) {
      // A whitespace-only item is an explicit space between words.
      if (current && str) current.text += " ";
      if (item.hasEOL && current) { lines.push(current); current = null; lastY = null; lastEndX = null; }
      return;
    }
    const x = item.transform[4];
    const y = item.transform[5];
    const fontSize = Math.hypot(item.transform[2], item.transform[3]) || item.height || 0;
    const bold = /bold/i.test(item.fontName || "");
    const endX = x + (item.width || 0);

    if (current && lastY !== null && Math.abs(y - lastY) <= Y_TOL) {
      // Some PDFs emit each glyph/word as a separate, tightly-kerned item with no
      // whitespace item between them (e.g. small-caps headers). Only insert a space
      // when there's an actual visible gap, so "J OINT P OSITION" doesn't happen.
      const gap = lastEndX === null ? 0 : x - lastEndX;
      const needsSpace = gap > fontSize * 0.15;
      const alreadyHasSpace = current.text.endsWith(" ") || str.startsWith(" ");
      current.text += (needsSpace && !alreadyHasSpace ? " " : "") + str;
      current.fontSize = Math.max(current.fontSize, fontSize);
      current.bold = current.bold || bold;
    } else {
      if (current) lines.push(current);
      current = { text: str, page: pageNum, fontSize, bold, y, x };
    }
    lastY = y;
    lastEndX = endX;
    if (item.hasEOL) {
      lines.push(current);
      current = null;
      lastY = null;
      lastEndX = null;
    }
  });
  if (current) lines.push(current);

  return lines
    .map(l => ({ ...l, text: l.text.replace(/\s+/g, " ").trim() }))
    .filter(l => l.text);
}

// The most common font size (weighted by text length) is treated as body text size.
function computeBodyFontSize(lines) {
  const counts = new Map();
  lines.forEach(l => {
    const rounded = Math.round(l.fontSize * 2) / 2;
    counts.set(rounded, (counts.get(rounded) || 0) + l.text.length);
  });
  let best = 12, bestCount = -1;
  counts.forEach((count, size) => {
    if (count > bestCount) { bestCount = count; best = size; }
  });
  return best;
}

function isHeadingLine(line, bodySize) {
  if (line.hint === "heading" || line.hint === "chapter") return true;
  const wordCount = line.text.split(/\s+/).length;
  if (wordCount > 20) return false;
  const sizeRatio = line.fontSize / (bodySize || 1);
  if (sizeRatio >= 1.15) return true;
  if (line.bold && sizeRatio >= 0.98 && wordCount <= 12) return true;
  return false;
}

// Figure/table captions ("Figure 3. ...", "Table 2: ...", "Source: ...") and the
// stray text that lives inside charts and tables (axis labels, numbers). Body
// text that merely mentions a figure ("Figure 3 shows ...") has no punctuation
// right after the number, so it doesn't match.
const CAPTION_START_RE =
  /^(?:(?:figure|fig\.?|table|exhibit|plate|photo|photograph|image|illustration|chart|graph|map|diagram|box)\s*\d+[A-Za-z]?\s*(?:[.:\-\u2013\u2014|]|$)|(?:source|sources|note|notes|credit|photo credit|image credit)\s*:)/i;
const NUMERIC_FRAGMENT_RE = /^[\d\s.,%\-\u2013\u2212+()\/:]+$/;

// Running headers/footers, copyright lines, DOIs, page numbers, journal/volume
// info, and submission-date lines — the administrative clutter around a paper,
// not its content.
const BOILERPLATE_PATTERNS = [
  /copyright/i,
  /all rights reserved/i,
  /^©/,
  /\bdoi\.org\b/i,
  /\b10\.\d{4,9}\/\S+/,
  /\bissn\b/i,
  /downloaded from/i,
  /terms and conditions/i,
  /creativecommons/i,
  /licen[sc]e/i,
  /^vol(ume)?\.?\s*\d+/i,
  /^no\.?\s*\d+(,|\s|$)/i,
  /^\d{1,4}$/,
  /\b(received|accepted|revised|submitted|published)\b.{0,30}\b(19|20)\d{2}\b/i,
  /^(?:\d+\s*\.\s*[a-e]\s*,?\s*){2,}$/i, // answer keys: "1. b, 2. b, 3. a"
];

function isBoilerplateLine(text, repeatCount, totalPages) {
  if (BOILERPLATE_PATTERNS.some(re => re.test(text))) return true;
  // A short line that repeats verbatim (aside from page numbers) across 2+ pages
  // is almost always a running header/footer, not real content.
  const wordCount = text.split(/\s+/).length;
  if (totalPages >= 2 && repeatCount >= 2 && wordCount <= 20) return true;
  return false;
}

// Classifies every line into title / author / heading / boilerplate / body,
// so playback can announce headings and skip the non-content parts.
function buildSentences(lines, bodySize, totalPages) {
  const repeatMap = new Map();
  lines.forEach(l => {
    const key = l.text.toLowerCase().replace(/\d+/g, "#").trim();
    if (!repeatMap.has(key)) repeatMap.set(key, new Set());
    repeatMap.get(key).add(l.page);
  });

  const sentences = [];
  let phase = "before-title"; // page-1 only: before-title -> front-matter -> done
  let currentPage = null;

  // Consecutive body lines are just typographic line-wraps within a paragraph —
  // buffer them and split into sentences together, so a sentence spanning a
  // line-wrap doesn't get cut into fragments at every line break.
  let bodyBuffer = [];
  let lastLine = null;
  let captionLines = 0; // >0 while we're inside a multi-line caption
  function flushBody() {
    if (!bodyBuffer.length) return;
    const text = bodyBuffer.map(b => b.text).join(" ");
    // Each sentence belongs to the page it starts on, even when the run of lines
    // it came from continues onto later pages.
    let offset = 0;
    const starts = bodyBuffer.map(b => { const at = offset; offset += b.text.length + 1; return { at, page: b.page }; });
    let cursor = 0;
    let line = 0;
    splitSentences(text).forEach(s => {
      const at = text.indexOf(s, cursor);
      if (at >= 0) cursor = at + s.length;
      while (line + 1 < starts.length && starts[line + 1].at <= Math.max(at, 0)) line++;
      sentences.push({ text: s, page: starts[line].page, type: "body" });
    });
    bodyBuffer = [];
  }

  lines.forEach(line => {
    if (line.page !== currentPage) {
      currentPage = line.page;
      if (currentPage !== 1) phase = "done";
    }

    const key = line.text.toLowerCase().replace(/\d+/g, "#").trim();
    const repeatCount = repeatMap.get(key)?.size || 0;

    // "Chapter 1", "Chapter 2", ... become the same string once digits are
    // masked, so they'd look like a running header repeated on every page —
    // but a large "Chapter N" line is a real chapter start, not page furniture.
    const isBigChapterHeading = line.hint === "chapter" ||
      (CHAPTER_TITLE_RE.test(line.text) && line.fontSize / (bodySize || 1) >= 1.15);
    // (Headings found by layout in single-font documents are exempt too: a section
    // name that also appears in the table of contents is not a running header.)
    const exempt = isBigChapterHeading || line.hint === "heading";
    // A short line carrying a sentence on ("figure 3.4).") can look like a
    // repeating footer once its digits are masked; its position says otherwise.
    const above = bodyBuffer[bodyBuffer.length - 1];
    const carriesOn = !!above && above.page === line.page && above.y - line.y > 0 &&
      above.y - line.y <= line.fontSize * 1.6 && !/[.!?:]$/.test(above.text) && Cleanup.TAIL_LINE_RE.test(line.text);

    if (!exempt && isBoilerplateLine(line.text, carriesOn ? 0 : repeatCount, totalPages)) {
      flushBody();
      sentences.push({ text: line.text, page: line.page, type: "boilerplate" });
      return;
    }

    if (line.hint === "author") {
      flushBody();
      sentences.push({ text: line.text, page: line.page, type: "author" });
      return;
    }

    const heading = isHeadingLine(line, bodySize);

    // Captions and chart/table text. A caption continues onto following lines
    // while they stay tightly spaced (no paragraph gap), at body size or
    // smaller, on the same page and column (gap > 0 means still moving down).
    const prevLine = lastLine && lastLine.page === line.page ? lastLine : null;
    lastLine = line;
    const sizeRatio = line.fontSize / (bodySize || 1);
    const gap = prevLine ? prevLine.y - line.y : -1;
    // A lower-case "figure 4.4." is a sentence carrying on, not a caption.
    const isCaptionStart = CAPTION_START_RE.test(line.text) && !/^\p{Ll}/u.test(line.text) &&
      !Cleanup.MENTION_RE.test(line.text); // "Figure 4.3a shows..."
    const continuesCaption =
      captionLines > 0 && captionLines < 6 && !heading && gap > 0 &&
      gap <= line.fontSize * 1.45 && sizeRatio <= 1.02;
    // "26, 18)." finishing a citation that began on the line above is text too.
    const closesCitation = Cleanup.CLOSER_RE.test(line.text) && bodyBuffer.length > 0 &&
      Cleanup.isOpen(bodyBuffer[bodyBuffer.length - 1].text);
    const isFigureFragment = !closesCitation && !carriesOn &&
      !heading && (sizeRatio < 0.88 || (NUMERIC_FRAGMENT_RE.test(line.text) && line.text.length <= 24));

    if (isCaptionStart || continuesCaption || isFigureFragment) {
      flushBody();
      captionLines = isFigureFragment && !isCaptionStart && !continuesCaption ? 0 : captionLines + 1;
      sentences.push({ text: line.text, page: line.page, type: "caption" });
      return;
    }
    captionLines = 0;

    if (line.page === 1 && phase === "before-title" && heading && CHAPTER_TITLE_RE.test(line.text)) {
      flushBody();
      sentences.push({ text: line.text, page: line.page, type: "heading" });
      phase = "done";
      return;
    }

    if (line.page === 1 && phase === "before-title") {
      if (heading) {
        flushBody();
        sentences.push({ text: line.text, page: line.page, type: "title" });
        phase = "front-matter";
      } else {
        bodyBuffer.push(line);
      }
      return;
    }

    if (line.page === 1 && phase === "front-matter") {
      if (heading) {
        flushBody();
        sentences.push({ text: line.text, page: line.page, type: "heading" });
        phase = "done";
      } else if (line.text.split(/\s+/).length <= 20) {
        flushBody();
        sentences.push({ text: line.text, page: line.page, type: "author" });
      } else {
        phase = "done";
        bodyBuffer.push(line);
      }
      return;
    }

    if (heading) {
      flushBody();
      sentences.push({ text: line.text, page: line.page, type: "heading" });
    } else {
      bodyBuffer.push(line);
    }
  });

  flushBody();
  return markStudyAids(sentences);
}

// ---------- Single-font documents ----------
// Some PDFs (text-only reflows, OCR'd books) use one font size for everything, so
// headings can't be told apart by size. There the layout and wording have to do it:
// a "Chapter N" line followed by a title, and short title-case lines that sit after
// a bigger-than-usual vertical gap.
const STOPWORDS = new Set("a an and as at but by for from in into of on or the to via vs with within".split(" "));
const CREDENTIAL_RE = /\b(?:Ph\.?D|MS|MSc|MEd|MA|MBA|MPH|DPT|DSc|EdD|DHSc|CSCS|TSAC-F|NSCA-CPT|FNSCA|ATC|RD|RSCC|CPT|MD|DO|DC|BS|BA)\b/;
const KNOWN_SECTION_RE = /^(?:key terms|study questions|learning objectives|conclusion|summary|introduction|abstract|references|bibliography|appendix(?:\s+[a-z0-9]+)?)$/i;

function looksLikeTitleCase(text) {
  const words = text.split(/\s+/).filter(w => /[A-Za-z]/.test(w));
  const content = words.filter(w => !STOPWORDS.has(w.toLowerCase()));
  if (!content.length) return false;
  return content.filter(w => /^[A-Z0-9(]/.test(w)).length / content.length >= 0.75;
}

function annotateFlatLines(lines) {
  const gaps = [];
  lines.forEach((l, k) => {
    const prev = lines[k - 1];
    if (prev && prev.page === l.page && prev.y > l.y) gaps.push(prev.y - l.y);
  });
  gaps.sort((a, b) => a - b);
  const typical = gaps.length ? gaps[Math.floor(gaps.length * 0.4)] || 12 : 12; // normal line spacing

  lines.forEach((l, k) => {
    if (l.hint) return;
    const text = l.text;
    const words = text.split(/\s+/).length;

    if (/^chapter\s+\d+$/i.test(text)) {
      const next = lines[k + 1];
      if (next && next.page - l.page <= 1 && /^[A-Za-z]/.test(next.text) &&
          next.text.split(/\s+/).length <= 14 && !/[.?!]$/.test(next.text)) {
        l.hint = "chapter";
        next.hint = "heading";
        for (let j = k + 2; j < k + 8 && lines[j]; j++) {
          const t = lines[j].text;
          if (/^after completing/i.test(t) || !CREDENTIAL_RE.test(t) || t.split(/\s+/).length > 14) break;
          lines[j].hint = "author";
        }
      }
      return;
    }
    if (/^chapter\s+\d+\s*:/i.test(text)) return; // a table-of-contents entry

    const prev = lines[k - 1];
    const gapRatio = prev && prev.page === l.page && prev.y > l.y ? (prev.y - l.y) / typical : 0;
    if (KNOWN_SECTION_RE.test(text) ||
        (gapRatio >= 1.35 && words <= 10 && text.length >= 4 && /^[A-Z]/.test(text) &&
         !/[.,;:?!)]$/.test(text) && !/^\d+[.)]\s/.test(text) && looksLikeTitleCase(text))) {
      l.hint = "heading";
    }
  });
}

// Everything before the first real chapter (cover, copyright, contents, preface) is
// front matter — skipped along with the other boilerplate.
function markFrontMatter(sentences) {
  const chapterIdxs = [];
  sentences.forEach((s, i) => { if (s.type === "heading" && CHAPTER_TITLE_RE.test(s.text)) chapterIdxs.push(i); });
  if (chapterIdxs.length < 3) return sentences;
  for (let i = 0; i < chapterIdxs[0]; i++) {
    if (sentences[i].type !== "title" && sentences[i].type !== "author") sentences[i].type = "boilerplate";
  }
  return sentences;
}

// End-of-chapter study aids (Key Terms, Study Questions, answer keys) are lists, not
// prose, and read badly aloud. They count as boilerplate, so the same toggle skips them.
const STUDY_AID_RE = /^(?:key terms|study questions|review questions|discussion questions|practice questions|answers? to (?:the )?(?:study |review )?questions)\s*:?$/i;

function markStudyAids(sentences) {
  let inAid = false;
  sentences.forEach(s => {
    if ((s.type === "heading" || s.type === "boilerplate") && STUDY_AID_RE.test(s.text.trim())) {
      inAid = true;
      s.type = "boilerplate";
    } else if (inAid) {
      if (s.type === "heading") inAid = false;
      else if (s.type === "body" || s.type === "caption") s.type = "boilerplate";
    }
  });
  return sentences;
}

// ---------- References section ----------
// Everything from a "References"/"Bibliography" heading until the next real
// section (appendix, acknowledgments, a new chapter...) is typed "references",
// so playback can skip it. Safe to run repeatedly (also used on older saved docs).
const REF_HEADING_RE = /^(?:(?:\d+|[ivx]+)[.)]?\s+)?(?:references?(?:\s+cited)?|reference\s+list|bibliography|works\s+cited|literature\s+cited|(?:recommended|suggested|selected|additional|further)\s+readings?)\s*:?$/i;
// Signs of a reference entry: "12. Name", a year, "41:313-338", "Smith, AB,".
const REF_ENTRY_RE = /^\d{1,3}\.\s+\p{Lu}|\b(?:19|20)\d{2}\b|\d+\s*:\s*\d+\s*[-–]\s*\d+|^\p{Lu}[\p{L}'’\-]+,?\s\p{Lu}{1,3}[,.]/u;
const REF_END_RE = /^(?:(?:\d+|[ivx]+|[a-z])[.)]?\s+)?(?:appendix|appendices|supplement|supplementary|acknowledg|about\s+the\s+authors?|author\s+(?:contributions|information)|index|glossary|notes?)\b/i;

function markReferenceSections(sentences, chapters = []) {
  // A reference list never runs past the start of the next chapter.
  const chapterStarts = new Set(chapters.filter(c => c.kind === "chapter").map(c => c.sentenceIndex));
  // Books often set the "References" title like a page header, so when it isn't
  // marked as a heading, what follows has to look like a reference list.
  const followedByEntries = i => sentences.slice(i + 1, i + 15).filter(s => REF_ENTRY_RE.test(s.text)).length >= 3;
  let inRefs = false;
  sentences.forEach((s, i) => {
    const isHeading = s.type === "heading";
    if (chapterStarts.has(i)) inRefs = false;
    if (REF_HEADING_RE.test(s.text.trim()) && (isHeading || s.type === "references" || followedByEntries(i))) {
      inRefs = true;
      s.type = "references";
    } else if (inRefs) {
      if (isHeading && (REF_END_RE.test(s.text.trim()) || CHAPTER_TITLE_RE.test(s.text.trim()))) inRefs = false;
      else s.type = "references";
    }
  });
  return sentences;
}

async function extractPdf(file) {
  const buf = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
  const allLines = [];
  const found = [];

  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const content = await page.getTextContent();
    allLines.push(...groupItemsIntoLines(content.items, pageNum));
    // A page whose pictures can't be listed shouldn't stop the text from loading.
    try { found.push(...await Figures.findOnPage(page, pageNum)); }
    catch (err) { console.warn(`Pictures on page ${pageNum}:`, err); }
    page.cleanup();

    const pct = Math.round((pageNum / pdf.numPages) * 100);
    els["upload-progress-fill"].style.width = pct + "%";
  }

  const bodySize = computeBodyFontSize(allLines);
  // Almost no size/bold variation means headings have to be found from layout.
  const flat = allLines.filter(l => isHeadingLine(l, bodySize)).length <= Math.max(3, pdf.numPages * 0.08);
  if (flat) annotateFlatLines(allLines);
  const built = buildSentences(allLines, bodySize, pdf.numPages);
  if (flat) markFrontMatter(built);
  const { sentences } = Cleanup.joinSplitSentences(built);
  const outline = await getPdfOutline(pdf);
  const chapters = buildChapters(sentences, outline);
  markReferenceSections(sentences, chapters);
  const figures = await Figures.addDrawn(pdf, Figures.tidy(found, allLines), sentences);

  const totalPages = pdf.numPages;
  pdf.destroy();
  return { sentences, totalPages, chapters, figures };
}

// ---------- Chapters ----------
const NUMBER_WORDS = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty";
const CHAPTER_TITLE_RE = new RegExp(`^(?:chapter|unit|part|module|lesson)\\s+(?:\\d+|[ivxlcdm]+|${NUMBER_WORDS})\\b`, "i");

// A PDF's own bookmarks (its table of contents) are the most reliable chapter
// list when the file has them — books and course readings usually do.
async function getPdfOutline(pdf) {
  try {
    const outline = await pdf.getOutline();
    if (!outline || !outline.length) return [];

    async function pageOf(item) {
      let dest = item.dest;
      if (typeof dest === "string") dest = await pdf.getDestination(dest);
      if (!Array.isArray(dest)) return null;
      const ref = dest[0];
      if (typeof ref === "number") return ref + 1;
      return (await pdf.getPageIndex(ref)) + 1;
    }

    // Textbooks often file chapters under "Part I", "Part II"...: list the
    // chapters themselves. If there are only a couple of top-level entries (one
    // book-title entry with everything inside), include one level down.
    const chapterRe = /^\s*(?:chapter|ch\.)\s*\d+/i;
    const holdsChapters = o => (o.items || []).some(c => chapterRe.test(c.title || "") || holdsChapters(c)) ||
      (/^\s*part\b/i.test(o.title || "") && (o.items || []).length > 0);
    const expand = list => list.flatMap(o => holdsChapters(o) ? expand(o.items) : [o]);
    let items = expand(outline);
    if (items.length < 3) items = items.flatMap(o => [o, ...(o.items || [])]);
    const result = [];
    for (const item of items) {
      const title = (item.title || "").replace(/\s+/g, " ").trim();
      const page = await pageOf(item).catch(() => null);
      if (title && page) result.push({ title, page });
    }
    return result;
  } catch (err) {
    console.warn("Couldn't read PDF outline:", err);
    return [];
  }
}

const normForMatch = t => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// Maps a bookmark (title + page) to the sentence where that chapter begins.
function locateChapterStart(sentences, title, page) {
  const want = normForMatch(title);
  const onOrAfter = [];
  for (let i = 0; i < sentences.length; i++) {
    if (sentences[i].page >= page && sentences[i].page <= page + 1) onOrAfter.push(i);
  }
  if (!onOrAfter.length) return -1;
  if (want.length >= 4) {
    const byHeading = onOrAfter.find(i => {
      const s = sentences[i];
      if (s.type !== "heading" && s.type !== "title") return false;
      const have = normForMatch(s.text);
      // Bookmark "Chapter 1: Foundations" vs heading lines "Chapter 1" / "Foundations":
      // match either direction so a title split over lines still finds its first line.
      return have.includes(want.slice(0, 40)) || (have.length >= 4 && want.includes(have));
    });
    if (byHeading !== undefined) return byHeading;
    const byText = onOrAfter.find(i => normForMatch(sentences[i].text).includes(want.slice(0, 40)));
    if (byText !== undefined) return byText;
  }
  const firstOnPage = onOrAfter.find(i => sentences[i].page === page && !["boilerplate", "caption"].includes(sentences[i].type));
  return firstOnPage !== undefined ? firstOnPage : -1;
}

// Fallback when the PDF has no usable bookmarks: "Chapter 3 ..."-style
// headings; failing that, every detected heading is offered as a "section".
function deriveChaptersFromHeadings(sentences) {
  const heads = [];
  sentences.forEach((s, i) => { if (s.type === "heading") heads.push(i); });

  const chapterIdxs = heads.filter(i => CHAPTER_TITLE_RE.test(sentences[i].text));
  if (chapterIdxs.length >= 2) {
    return chapterIdxs.map(i => {
      // "Chapter 3" and its title are often two separate heading lines — join them.
      const next = sentences[i + 1];
      const title = next && next.type === "heading" && !CHAPTER_TITLE_RE.test(next.text)
        ? `${sentences[i].text} — ${next.text}`
        : sentences[i].text;
      return { title, sentenceIndex: i, page: sentences[i].page, kind: "chapter" };
    });
  }
  if (heads.length >= 2) {
    return heads.map(i => ({ title: sentences[i].text, sentenceIndex: i, page: sentences[i].page, kind: "section" }));
  }
  return [];
}

function buildChapters(sentences, outline) {
  if (outline && outline.length >= 2) {
    const seen = new Set();
    const chapters = [];
    for (const o of outline) {
      const idx = locateChapterStart(sentences, o.title, o.page);
      if (idx < 0 || seen.has(idx)) continue;
      seen.add(idx);
      chapters.push({ title: o.title, sentenceIndex: idx, page: sentences[idx].page, kind: "chapter" });
    }
    chapters.sort((a, b) => a.sentenceIndex - b.sentenceIndex);
    if (chapters.length >= 2) return chapters;
  }
  return deriveChaptersFromHeadings(sentences);
}

// ---------- Upload flow ----------
// New documents land in whichever folder you're currently browsing (or
// ungrouped, at the top level), so uploading while inside a folder just works.
async function saveAndOpenDoc(title, sentences, totalPages, chapters, open = true, { figures, file } = {}) {
  const doc = {
    id: crypto.randomUUID(),
    title: title || "Untitled",
    addedAt: Date.now(),
    lastOpenedAt: Date.now(),
    sentences,
    totalPages,
    position: 0,
    chapters: chapters || [],
    folderId: state.currentFolderId,
    figures: figures || [],
    notes: [],
    cleanup: CLEANUP_VERSION,
  };
  if (file) {
    // Keeping the file is what makes pictures possible, but never worth losing
    // the document over if storage is short.
    try { await dbPutFile(doc.id, file); doc.hasFile = true; }
    catch (err) { console.warn("Couldn't keep the PDF:", err); doc.figures = []; }
  }
  await dbPut(doc);
  state.docs.push(doc);
  renderLibrary();
  if (open) openReader(doc.id);
}

// Shared by the file picker, the "paste a link" fetcher, and incoming PDFs
// handed off from the Chrome extension.
// Copies the whole file into memory as soon as it's chosen. A file in a cloud
// folder can take a moment to download, so a failed read is tried again.
async function readIntoMemory(file) {
  for (let attempt = 1; ; attempt++) {
    try {
      return new File([await file.arrayBuffer()], file.name, { type: "application/pdf" });
    } catch (err) {
      if (err.name !== "NotReadableError" || attempt === 4) throw err;
      await new Promise(resolve => setTimeout(resolve, attempt * 1000));
    }
  }
}

const BLOCKED_FILE_MESSAGE =
  "Your computer wouldn't let the app read that file. The PDF itself is probably fine.\n\n" +
  "Quickest fix: copy the PDF into your Downloads folder and add that copy.\n\n" +
  "Lasting fix on a Mac: System Settings, Privacy & Security, Files & Folders, Google Chrome, " +
  "then turn on the folder your file is in (such as Desktop). Quit Chrome and open the app again.";

async function ingestFile(file, titleHint, open = true) {
  els["upload-progress"].classList.remove("hidden");
  els["upload-progress-fill"].style.width = "0%";

  let stage = "read";
  try {
    file = await readIntoMemory(file);
    // A login or "access denied" page saved with a .pdf name is the usual culprit.
    const head = new TextDecoder("latin1").decode(await file.slice(0, 1024).arrayBuffer());
    if (!head.includes("%PDF")) {
      alert(file.size === 0
        ? "That file is empty. If it's in iCloud or Google Drive, download it to this device first, then add it."
        : "That file isn't a PDF, even if its name says so. It's often a sign-in or error page saved by mistake. Download the PDF again from the source.");
      return false;
    }
    const { sentences, totalPages, chapters, figures } = await extractPdf(file);
    if (sentences.reduce((n, s) => n + s.text.length, 0) < 40 * Math.min(totalPages, 5)) {
      alert("This PDF is made of scanned pictures with no text in it, so there's nothing to read aloud. A text version, or one run through OCR, will work.");
      return false;
    }
    stage = "save";
    await saveAndOpenDoc((titleHint || file.name).replace(/\.pdf$/i, ""), sentences, totalPages, chapters, open, { figures, file });
    return true;
  } catch (err) {
    console.error(err);
    const detail = `${err?.name || "Error"}: ${err?.message || err}`;
    if (err?.name === "NotReadableError") {
      alert(BLOCKED_FILE_MESSAGE);
    } else if (err?.name === "PasswordException") {
      alert("That PDF is password-protected. Save an unlocked copy (open it, then Print to PDF) and add that one.");
    } else if (stage === "save") {
      alert(`The PDF was read, but it couldn't be saved on this device.\n\n${detail}`);
    } else {
      alert(`Couldn't read that PDF.\n\n${detail}`);
    }
    return false;
  } finally {
    els["upload-progress"].classList.add("hidden");
  }
}

// A page of plain web text (from the Chrome extension's "Read this page
// aloud" button) has no font-size data, so it's just one flat "body" flow —
// no heading/title/boilerplate detection, unlike PDFs.
async function ingestPlainText(title, text, images = []) {
  const sentences = [];
  const figures = [];
  // Odd-numbered pieces of the split are picture markers.
  text.split(/\u2063(\d+)\u2063/).forEach((piece, n) => {
    if (n % 2 === 0) {
      splitSentences(piece).forEach(s => sentences.push({ text: s, page: 1, type: "body" }));
      return;
    }
    const image = images[Number(piece)];
    if (!image) return;
    // One "page" per picture keeps each one in its place.
    const page = figures.length + 1;
    sentences.forEach(s => { if (!s.placed) { s.page = page; s.placed = true; } });
    figures.push({ page, url: image.url, caption: image.caption });
    if (image.caption) sentences.push({ text: image.caption, page, type: "caption", placed: true });
  });
  if (!sentences.length) {
    alert("Couldn't find readable text on that page.");
    return false;
  }
  sentences.forEach(s => { if (!s.placed) s.page = figures.length + 1; delete s.placed; });
  await saveAndOpenDoc(title, sentences, figures.length + 1, [], true, { figures });
  return true;
}

els["file-input"].addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  await ingestFile(file);
  e.target.value = ""; // so the same file can be picked again
});

// ---------- Drag & drop (handy on desktop) ----------
// Drop one or more PDFs anywhere on the library screen. One file opens straight
// away; several are all added to the library (and the current folder) at once.
function dragHasFiles(e) {
  return e.dataTransfer && [...(e.dataTransfer.types || [])].includes("Files");
}
const libraryVisible = () => !els["library-view"].classList.contains("hidden");

let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  if (libraryVisible()) document.body.classList.add("dragging");
});
window.addEventListener("dragover", (e) => {
  // Without this the browser would just navigate to the dropped file.
  if (dragHasFiles(e)) e.preventDefault();
});
window.addEventListener("dragleave", (e) => {
  if (!dragHasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) document.body.classList.remove("dragging");
});
window.addEventListener("drop", async (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove("dragging");
  if (!libraryVisible()) return;

  const files = [...e.dataTransfer.files];
  const pdfs = files.filter(f => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
  if (!pdfs.length) {
    alert("That doesn't look like a PDF. Drop a .pdf file to add it.");
    return;
  }
  for (let n = 0; n < pdfs.length; n++) {
    await ingestFile(pdfs[n], undefined, pdfs.length === 1);
  }
});

// ---------- Paste a link to a PDF or webpage (works in any browser, e.g. Safari) ----------
function titleFromUrl(url) {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "");
    return last.replace(/\.pdf$/i, "") || "Untitled";
  } catch {
    return "Untitled";
  }
}

// Same clutter-exclusion list used by the Chrome extension's "read this page"
// mode. Kept in sync manually since this runs in a different context (a
// detached, unrendered document parsed from fetched HTML, not a live tab).
const HTML_CLUTTER_SELECTORS =
  "nav, header, footer, aside, [role='navigation'], [role='banner'], " +
  "[role='contentinfo'], .toc, #toc, .vector-toc, .vector-page-toolbar, " +
  ".navbox, .mw-editsection, script, style, noscript, template, svg, " +
  "figure, figcaption, picture, [class*='caption']";

// Extracts readable article text from a fetched HTML string. The document is
// parsed but never attached/rendered, so innerText (which depends on layout)
// isn't usable here — textContent is used instead, with a space inserted
// after each block-level element so words from adjacent tags don't run
// together. This can't see content that a page renders via client-side JS
// after load (React/Vue-style single-page apps) since we only have the raw
// HTML the server returned.
function extractReadableTextFromHTML(html, baseUrl) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const images = [];
  // Swap each real picture for a marker, so its place in the text survives the cleanup.
  if (baseUrl) {
    doc.querySelectorAll("img").forEach(img => {
      if (img.closest("nav, header, footer, aside")) return;
      const src = img.getAttribute("data-src") || img.getAttribute("src");
      const width = Number(img.getAttribute("width")), height = Number(img.getAttribute("height"));
      if (!src || src.startsWith("data:") || (width && width < 120) || (height && height < 90)) return;
      let url;
      try { url = new URL(src, baseUrl).href; } catch { return; }
      const figure = img.closest("figure");
      const caption = (figure?.querySelector("figcaption")?.textContent || img.alt || "").replace(/\s+/g, " ").trim();
      images.push({ url, caption });
      (figure || img.closest("picture") || img).replaceWith(doc.createTextNode(` \u2063${images.length - 1}\u2063 `));
    });
  }
  const BLOCK_TAGS = "p, div, section, article, li, h1, h2, h3, h4, h5, h6, blockquote, tr, td, br";

  function cleanText(el) {
    const clone = el.cloneNode(true);
    clone.querySelectorAll(HTML_CLUTTER_SELECTORS).forEach(n => n.remove());
    clone.querySelectorAll(BLOCK_TAGS).forEach(n => n.appendChild(doc.createTextNode(" ")));
    return (clone.textContent || "").replace(/\s+/g, " ").trim();
  }

  let best = null;
  let bestLen = 0;
  doc.querySelectorAll("article, main, [role='main']").forEach(el => {
    const len = cleanText(el).length;
    if (len > bestLen) { bestLen = len; best = el; }
  });
  if (!best || bestLen < 200) {
    const bodyLen = cleanText(doc.body).length;
    doc.querySelectorAll("div, section").forEach(el => {
      const len = cleanText(el).length;
      if (len > bestLen && len < bodyLen * 0.95) { bestLen = len; best = el; }
    });
  }

  const title = (doc.querySelector("title")?.textContent || "").trim();
  return { title, text: cleanText(best || doc.body), images };
}

els["url-form"].addEventListener("submit", async (e) => {
  e.preventDefault();
  const url = els["url-input"].value.trim();
  if (!url) return;

  els["url-status"].textContent = "Fetching…";
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const contentType = res.headers.get("content-type") || "";
    const looksLikePdf = contentType.includes("pdf") || /\.pdf(?:[?#]|$)/i.test(url);

    let ok;
    if (looksLikePdf) {
      const blob = await res.blob();
      const file = new File([blob], titleFromUrl(url) + ".pdf", { type: "application/pdf" });
      ok = await ingestFile(file, titleFromUrl(url));
    } else {
      const html = await res.text();
      const { title, text, images } = extractReadableTextFromHTML(html, res.url || url);
      ok = await ingestPlainText(title || titleFromUrl(url), text, images);
    }
    els["url-status"].textContent = "";
    if (ok) els["url-input"].value = "";
  } catch (err) {
    console.error(err);
    els["url-status"].textContent =
      "Couldn't fetch that link directly (the site may block cross-site requests, or it needs you to be logged in). " +
      "Try downloading/saving the content, then use Upload PDF instead.";
  }
});

// ---------- Incoming content from the Read Aloud Chrome extension ----------
window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || data.source !== "read-aloud-extension") return;

  if (data.type === "incoming-pdf") {
    const file = new File([data.buffer], data.name || "Untitled.pdf", { type: "application/pdf" });
    ingestFile(file);
  } else if (data.type === "incoming-page-text") {
    ingestPlainText(data.title, data.text);
  } else if (data.type === "stop-speech") {
    yieldSpeechTo("the browser extension");
  }
});

// ---------- Folders ----------
async function createFolder(name) {
  const folder = { id: crypto.randomUUID(), name, createdAt: Date.now() };
  await dbPutFolder(folder);
  state.folders.push(folder);
  return folder;
}

function openFolder(id) {
  state.currentFolderId = id;
  renderLibrary();
}

function closeFolder() {
  state.currentFolderId = null;
  renderLibrary();
}

els["folder-back-btn"].addEventListener("click", closeFolder);

// ---------- Library rendering ----------
function renderFoldersBar() {
  const bar = els["folders-bar"];
  bar.innerHTML = "";
  // Folders are only browsable one level deep, so the bar (and the option to
  // create a new one) only shows at the top level, not while inside a folder.
  if (state.currentFolderId !== null) return;

  state.folders
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
    .forEach(folder => {
      const count = state.docs.filter(d => d.folderId === folder.id).length;
      const card = document.createElement("div");
      card.className = "folder-card";
      card.innerHTML = `<span class="folder-name"></span> <span class="folder-count">${count}</span> <button class="folder-delete-btn" title="Delete folder" aria-label="Delete folder">✕</button>`;
      card.querySelector(".folder-name").textContent = folder.name;
      card.addEventListener("click", () => openFolder(folder.id));
      card.querySelector(".folder-delete-btn").addEventListener("click", async (ev) => {
        ev.stopPropagation();
        if (confirm(`Delete folder "${folder.name}"? Documents inside will stay, just ungrouped.`)) {
          await dbDeleteFolder(folder.id);
          state.folders = state.folders.filter(f => f.id !== folder.id);
          const affected = state.docs.filter(d => d.folderId === folder.id);
          for (const d of affected) {
            d.folderId = null;
            await dbPut(d);
          }
          renderLibrary();
        }
      });
      bar.appendChild(card);
    });

  const newCard = document.createElement("div");
  newCard.className = "folder-card new-folder-card";
  newCard.textContent = "+ New folder";
  newCard.addEventListener("click", async () => {
    const name = prompt("Folder name:");
    if (name && name.trim()) await createFolder(name.trim());
    renderLibrary();
  });
  bar.appendChild(newCard);
}

function buildFolderSelect(doc) {
  const select = document.createElement("select");
  select.className = "folder-select";
  select.title = "Move to folder";

  const noneOpt = document.createElement("option");
  noneOpt.value = "";
  noneOpt.textContent = "No folder";
  select.appendChild(noneOpt);

  state.folders
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
    .forEach(folder => {
      const opt = document.createElement("option");
      opt.value = folder.id;
      opt.textContent = folder.name;
      select.appendChild(opt);
    });

  const newOpt = document.createElement("option");
  newOpt.value = "__new__";
  newOpt.textContent = "+ New folder…";
  select.appendChild(newOpt);

  select.value = doc.folderId || "";

  select.addEventListener("click", (ev) => ev.stopPropagation());
  select.addEventListener("change", async (ev) => {
    ev.stopPropagation();
    let targetId = select.value;
    if (targetId === "__new__") {
      const name = prompt("Folder name:");
      if (!name || !name.trim()) {
        select.value = doc.folderId || "";
        return;
      }
      const folder = await createFolder(name.trim());
      targetId = folder.id;
    }
    doc.folderId = targetId || null;
    await dbPut(doc);
    renderLibrary();
  });

  return select;
}

function renderLibrary() {
  const grid = els["doc-grid"];
  grid.innerHTML = "";

  const inFolder = state.currentFolderId !== null;
  els["folder-back-btn"].classList.toggle("hidden", !inFolder);
  if (inFolder) {
    const folder = state.folders.find(f => f.id === state.currentFolderId);
    els["library-title"].textContent = folder ? folder.name : "Read Aloud";
    if (!folder) state.currentFolderId = null; // folder was deleted elsewhere; fall back
  } else {
    els["library-title"].textContent = "Read Aloud";
  }

  renderFoldersBar();

  const visibleDocs = state.docs.filter(d => (d.folderId || null) === state.currentFolderId);
  const sorted = visibleDocs.sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);

  els["empty-state"].classList.toggle("hidden", sorted.length > 0);

  sorted.forEach(doc => {
    const card = document.createElement("div");
    card.className = "doc-card";
    const pct = doc.sentences.length ? Math.round((doc.position / doc.sentences.length) * 100) : 0;
    card.innerHTML = `
      <button class="delete-btn">Delete</button>
      <h3></h3>
      <div class="meta">${doc.totalPages} page${doc.totalPages === 1 ? "" : "s"}, ${pct}% read</div>
      <div class="card-progress-bar"><div class="card-progress-fill" style="width:${pct}%"></div></div>
    `;
    card.querySelector("h3").textContent = doc.title;
    card.appendChild(buildFolderSelect(doc));
    card.addEventListener("click", () => openReader(doc.id));
    card.querySelector(".delete-btn").addEventListener("click", async (ev) => {
      ev.stopPropagation();
      if (confirm(`Delete "${doc.title}"?`)) {
        // Otherwise closing the app would save the last-read document back again.
        if (state.currentDoc?.id === doc.id) state.currentDoc = null;
        await dbDelete(doc.id);
        state.docs = state.docs.filter(d => d.id !== doc.id);
        renderLibrary();
      }
    });
    grid.appendChild(card);
  });
}

// ---------- Saved documents ----------
// Documents added before the current text cleanup are brought up to date the
// first time they're opened: split sentences joined, chapters re-read. The
// reading position and notes move with their sentences.
const CLEANUP_VERSION = 2;
const upgrades = new Map(); // id -> promise, so one document is never done twice

async function upgradeDoc(doc) {
  const isPdf = doc.totalPages > 1 && !doc.cleanup; // sentences are only joined once
  const { sentences, map } = isPdf
    ? Cleanup.joinSplitSentences(doc.sentences)
    : { sentences: doc.sentences, map: doc.sentences.map((s, i) => i) };

  let chapters = (doc.chapters || []).map(c => ({ ...c, sentenceIndex: map[c.sentenceIndex] ?? 0 }));
  if (doc.hasFile) {
    try {
      const file = await dbGetFile(doc.id);
      const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
      const outline = await getPdfOutline(pdf);
      if (outline.length >= 2) chapters = buildChapters(sentences, outline);
      if (doc.figures) doc.figures = await Figures.addDrawn(pdf, doc.figures, sentences);
      pdf.destroy();
    } catch (err) { console.warn("Couldn't re-read the chapters:", err); }
  }

  const notes = [];
  (doc.notes || []).forEach(note => {
    const index = map[note.index] ?? 0;
    const same = notes.find(n => n.index === index);
    if (same) same.text += `\n${note.text}`; // two halves of one sentence had a note each
    else notes.push({ ...note, index });
  });

  doc.position = map[doc.position || 0] ?? 0;
  doc.sentences = sentences;
  doc.chapters = chapters;
  doc.notes = notes;
  doc.cleanup = CLEANUP_VERSION;
  await dbPut(doc);
}

// ---------- Reader ----------
function openReader(id) {
  const doc = state.docs.find(d => d.id === id);
  if (!doc) return;
  if (doc.cleanup !== CLEANUP_VERSION) {
    if (!upgrades.has(id)) {
      upgrades.set(id, upgradeDoc(doc)
        .catch(err => { console.warn("Couldn't update this document:", err); doc.cleanup = CLEANUP_VERSION; })
        .then(() => { upgrades.delete(id); openReader(id); }));
    }
    return;
  }
  stopSpeech();
  if (!state.voices.length) populateVoices(); // some phones load voices late
  state.currentDoc = doc;
  state.idx = doc.position || 0;
  doc.lastOpenedAt = Date.now();
  // Documents saved before chapter detection existed get chapters derived
  // from their headings on first open.
  markStudyAids(doc.sentences);
  if (!doc.chapters) doc.chapters = deriveChaptersFromHeadings(doc.sentences);
  markReferenceSections(doc.sentences, doc.chapters);
  dbPut(doc);

  els["reader-title"].textContent = doc.title;
  Figures.release();
  renderReadingPane(doc);
  decorateFigures(doc);
  markNotes(doc);
  if (localStorage.getItem("ra-voice-notice")) {
    localStorage.removeItem("ra-voice-notice");
    // After the rest of opening, which clears any earlier notice.
    setTimeout(() => showSpeechNotice("Your voice is now one built into this device. The natural voices can freeze the computer and make words repeat; they're still in the voice menu if you want them."), 0);
  }
  populateChapters(doc);
  updateProgressUI();
  scrollToSentence(state.idx, false);

  els["library-view"].classList.add("hidden");
  els["reader-view"].classList.remove("hidden");
}

function closeReader() {
  stopSpeech();
  PhoneVoices.unload();
  Figures.release();
  NaturalVoices.unload();
  els["sleep-select"].value = "0";
  setSleepTimer("0");
  if (state.currentDoc) {
    state.currentDoc.position = state.idx;
    dbPut(state.currentDoc);
  }
  renderLibrary();
  els["reader-view"].classList.add("hidden");
  els["library-view"].classList.remove("hidden");
}

els["back-btn"].addEventListener("click", closeReader);

function renderReadingPane(doc) {
  const pane = els["reading-pane"];
  pane.innerHTML = "";
  let lastPage = null;
  doc.sentences.forEach((s, i) => {
    if (s.page !== lastPage) {
      const marker = document.createElement("span");
      marker.className = "page-marker";
      marker.textContent = `Page ${s.page}`;
      pane.appendChild(marker);
      lastPage = s.page;
    }
    const span = document.createElement("span");
    span.className = `sentence type-${s.type || "body"}`;
    span.id = `sent-${i}`;
    span.textContent = s.text + " ";
    span.addEventListener("click", () => jumpToSentence(i));
    pane.appendChild(span);
  });
}

// ---------- Chapter navigation ----------
function populateChapters(doc) {
  const chapters = doc.chapters || [];
  state.chapterStarts = new Map(chapters.map(c => [c.sentenceIndex, c]));
  const select = els["chapter-select"];
  select.innerHTML = "";
  chapters.forEach((c, n) => {
    const opt = document.createElement("option");
    opt.value = String(c.sentenceIndex);
    opt.textContent = c.title.length > 70 ? c.title.slice(0, 67) + "…" : c.title;
    opt.dataset.n = String(n);
    select.appendChild(opt);
  });
  const isChapters = chapters.some(c => c.kind === "chapter");
  select.title = isChapters ? "Jump to chapter" : "Jump to section";
  els["chapter-bar"].classList.toggle("hidden", chapters.length < 2);
  els["sleep-select"].querySelector('option[value="chapter"]').disabled = chapters.length < 2;
}

// Index (into doc.chapters) of the chapter the reading position is currently in.
function currentChapterIndex() {
  const chapters = state.currentDoc?.chapters || [];
  let cur = -1;
  chapters.forEach((c, n) => { if (c.sentenceIndex <= state.idx) cur = n; });
  return cur;
}

function goToChapter(n) {
  const chapters = state.currentDoc?.chapters || [];
  if (n < 0 || n >= chapters.length) return;
  const target = chapters[n].sentenceIndex;
  state.idx = target;
  highlightSentence(target);
  scrollToSentence(target);
  updateProgressUI();
  persistPosition();
  if (state.isPlaying) speakFrom(target);
}

els["chapter-select"].addEventListener("change", () => {
  goToChapter(els["chapter-select"].selectedIndex);
});

els["chapter-next"].addEventListener("click", () => goToChapter(currentChapterIndex() + 1));

els["chapter-prev"].addEventListener("click", () => {
  const chapters = state.currentDoc?.chapters || [];
  const cur = currentChapterIndex();
  // Partway into a chapter, "previous" restarts it; at its very start, go back one.
  if (cur >= 0 && state.idx > chapters[cur].sentenceIndex) goToChapter(cur);
  else goToChapter(cur - 1);
});

els["chapter-only"].addEventListener("change", () => {
  localStorage.setItem("ra-chapter-only", els["chapter-only"].checked ? "1" : "0");
  if (state.isPlaying && ownVoiceId()) speakFrom(state.idx);
});

function updateSkipVisualState() {
  els["reading-pane"].classList.toggle("skip-extras-active", els["skip-extras"].checked);
  els["reading-pane"].classList.toggle("skip-refs-active", els["skip-refs"].checked);
}

function highlightSentence(i) {
  clearWordHighlight();
  const prev = els["reading-pane"].querySelector(".sentence.active");
  if (prev) prev.classList.remove("active");
  const el = document.getElementById(`sent-${i}`);
  if (el) el.classList.add("active");
}

function scrollToSentence(i, smooth = true) {
  const el = document.getElementById(`sent-${i}`);
  if (el) el.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "center" });
}

function updateProgressUI() {
  const doc = state.currentDoc;
  if (!doc) return;
  const total = doc.sentences.length;
  els["progress-text"].textContent = `Page ${doc.sentences[Math.min(state.idx, total - 1)]?.page ?? "-"} of ${doc.totalPages}`;
  const pct = total ? (state.idx / total) * 100 : 0;
  els["reader-progress-fill"].style.width = pct + "%";

  const cur = currentChapterIndex();
  if (cur >= 0 && els["chapter-select"].selectedIndex !== cur) els["chapter-select"].selectedIndex = cur;
}

function jumpToSentence(i) {
  state.idx = i;
  highlightSentence(i);
  updateProgressUI();
  if (state.isPlaying) {
    speakFrom(i);
  }
  persistPosition();
}

// Saving rewrites the whole document (several MB for a textbook), so while
// reading it happens at most every few seconds, and again when the app is hidden.
let saveTimer = null;

function flushPosition() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const doc = state.currentDoc;
  if (doc && state.docs.some(d => d.id === doc.id)) dbPut(doc);
}

function persistPosition() {
  if (!state.currentDoc) return;
  state.currentDoc.position = state.idx;
  if (!saveTimer) saveTimer = setTimeout(flushPosition, 5000);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden" && saveTimer) flushPosition();
});

// ---------- Speech ----------
function currentVoice() {
  const id = els["voice-select"].value;
  return state.voices.find(v => v.voiceURI === id) || null;
}

// Chrome has ONE speech queue for the whole browser, shared by every tab, window
// and profile. An utterance that is playing OR merely paused in one place makes
// speech in every other place wait behind it and never start. So this app never
// leaves an utterance paused: "Pause" stops speaking and remembers the spot (Play
// then re-reads that sentence), and starting playback here tells any other Read
// Aloud window to stop.
let speechGeneration = 0; // bumped on every stop, so late events from old speech are ignored

function hardStopSpeech() {
  speechGeneration++;
  // On iPhone, cancel() just before speak() can leave the next sentence silent.
  if (!isIOS || speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
  NaturalVoices.stop();
  PhoneVoices.stop();
  setPlayerNote("");
  clearWordHighlight();
}

// ---------- Word-by-word highlighting ----------
// Uses the CSS Custom Highlight API so no DOM is rebuilt while reading. The spoken
// text differs from the displayed text (skipped parentheses, "Heading:" prefix,
// pronunciation fixes), so each spoken word is matched forward to the next
// displayed word instead of mapping character offsets.
const wordHighlightSupported = typeof Highlight === "function" && typeof CSS !== "undefined" && "highlights" in CSS;
const normWord = w => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function tokenizeWords(text) {
  const tokens = [];
  for (const m of text.matchAll(/\S+/g)) {
    const norm = normWord(m[0]);
    if (norm) tokens.push({ start: m.index, end: m.index + m[0].length, norm });
  }
  return tokens;
}

function clearWordHighlight() {
  if (wordHighlightSupported) CSS.highlights.delete("ra-word");
}

function showWordHighlight(i, token) {
  if (!wordHighlightSupported) return;
  const node = document.getElementById(`sent-${i}`)?.firstChild;
  if (!node || node.nodeType !== Node.TEXT_NODE) return;
  try {
    const range = new Range();
    range.setStart(node, token.start);
    range.setEnd(node, token.end);
    CSS.highlights.set("ra-word", new Highlight(range));
  } catch { /* text changed under us; skip this word */ }
}

// ---------- Pronunciations & skipped words ----------
let pronunciations = [];
let pronRegexes = [];
try { pronunciations = JSON.parse(localStorage.getItem("ra-pron") || "[]"); } catch { pronunciations = []; }

function compilePronunciations() {
  pronRegexes = pronunciations.map(({ from, to }) => ({
    re: new RegExp(
      "(?<![\\p{L}\\p{N}])" +
      from.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+") +
      "(?![\\p{L}\\p{N}])", "giu"),
    to,
  }));
}
compilePronunciations();

function applyPronunciations(text) {
  if (!pronRegexes.length) return text;
  let out = text;
  pronRegexes.forEach(({ re, to }) => { out = out.replace(re, () => to); });
  if (out === text) return text;
  return out.replace(/\s+([,.;:!?])(?!\d)/g, "$1").replace(/\s{2,}/g, " ").trim();
}

// Web links and DOIs are noise when read aloud.
function stripWebLinks(text) {
  const out = text
    .replace(/\b(?:https?:\/\/|www\.)[^\s<>]*[^\s<>.,;:!?)\]]/gi, "")
    .replace(/\b(?:doi:\s*)?10\.\d{4,9}\/[^\s<>]*[^\s<>.,;:!?)\]]/gi, "");
  if (out === text) return text;
  return out.replace(/\s+([,.;:!?])(?!\d)/g, "$1").replace(/\s{2,}/g, " ").trim();
}

// ---- Only one Read Aloud window should be speaking at a time ----
const speechInstanceId = (crypto.randomUUID && crypto.randomUUID()) || String(Math.random());
const speechChannel = "BroadcastChannel" in window ? new BroadcastChannel("read-aloud-speech") : null;

function announceSpeechClaim() {
  if (speechChannel) speechChannel.postMessage({ type: "claim", id: speechInstanceId });
  // the Chrome extension (if installed) relays this to its own players
  window.postMessage({ source: "read-aloud-app", type: "claim" }, window.location.origin);
}

function yieldSpeechTo(who) {
  if (!state.isPlaying) return;
  stopSpeech();
  showSpeechNotice(`Stopped here because reading started in ${who}.`);
}

if (speechChannel) {
  speechChannel.onmessage = (e) => {
    if (e.data && e.data.type === "claim" && e.data.id !== speechInstanceId) yieldSpeechTo("another Read Aloud window");
  };
}

// Which sentences are skipped right now, given the toggles.
function isSkippedSentence(s) {
  const t = s.type || "body";
  if (els["skip-extras"].checked && ["title", "author", "boilerplate", "caption"].includes(t)) return true;
  if (els["skip-refs"].checked && t === "references") return true;
  return false;
}

function spokenTextFor(i) {
  const sentence = state.currentDoc.sentences[i];
  const chapter = state.chapterStarts.get(i);
  let spoken = sentence.text;
  if (els["skip-parens"].checked) spoken = stripCitationsAndAsides(spoken);
  else if (els["skip-cites"].checked) spoken = Cleanup.stripCitations(spoken);
  spoken = Cleanup.healHyphens(spoken);
  if (els["skip-refs"].checked) spoken = stripWebLinks(spoken);
  spoken = applyPronunciations(spoken);
  if (sentence.type === "heading" && spoken) spoken = `Heading: ${spoken}`;
  // A chapter that begins mid-text (no heading line of its own) still gets announced.
  if (chapter && chapter.kind === "chapter" && sentence.type !== "heading" && spoken) {
    spoken = `Chapter: ${chapter.title}. ${spoken}`;
  }
  // The title under "CHAPTER 3" often doubles as the page header, which gets
  // skipped, so take the full title from the chapter list.
  const next = state.currentDoc.sentences[i + 1];
  if (chapter && /^chapter\s+\d+$/i.test(sentence.text) && next && isSkippedSentence(next)) {
    spoken = `${chapter.title}.`;
  }
  return spoken;
}

// ---------- Natural voices ----------
let naturalAvailable = false;

function naturalVoiceId() {
  const value = els["voice-select"].value;
  return value.startsWith("natural:") ? value.slice(8) : null;
}

function setPlayerNote(text) {
  clearTimeout(setPlayerNote.timer);
  els["player-note"].textContent = text;
}

// The same pacing for any voice that gives no word timings.
function highlightByFraction(i, fraction) {
  const tokens = tokenizeWords(state.currentDoc.sentences[i].text);
  const length = tokens.reduce((n, t) => n + t.norm.length + 1, 0);
  let seen = 0;
  const token = tokens.find(t => (seen += t.norm.length + 1) >= fraction * length);
  if (token) showWordHighlight(i, token);
}

// ---------- The app's own voices (phone-voices.js) ----------
function ownVoiceId() {
  const value = els["voice-select"].value;
  return value.startsWith("own:") ? value.slice(4) : null;
}

// Anything that changes what would be read; audio made before such a change is stale.
function ownVoiceKey() {
  return [state.currentDoc.id, els["voice-select"].value, els["skip-parens"].checked, els["skip-cites"].checked, els["skip-refs"].checked,
    els["skip-extras"].checked, els["chapter-only"].checked, sleep.chapter, localStorage.getItem("ra-pron")].join("|");
}

function speakOwn(i) {
  const doc = state.currentDoc;
  const source = (from) => {
    let j = from;
    for (; j < doc.sentences.length; j++) {
      if (j > i && state.chapterStarts.has(j) && (els["chapter-only"].checked || sleep.chapter)) break;
      if (isSkippedSentence(doc.sentences[j])) continue;
      const text = spokenTextFor(j);
      if (text) return { index: j, text, pause: doc.sentences[j].type === "heading" ? 0.45 : 0.18, after: j + 1 };
    }
    return { done: true, at: j };
  };

  setPlayerNote.timer = setTimeout(() => { els["player-note"].textContent = "Preparing audio…"; }, 600);
  PhoneVoices.start({
    voiceId: ownVoiceId(),
    from: i,
    rate: parseFloat(els["rate-slider"].value),
    key: ownVoiceKey(),
    source,
    hooks: {
      onSentence: (j) => {
        setPlayerNote("");
        state.idx = j;
        if (sleep.endsAt && Date.now() >= sleep.endsAt) {
          persistPosition();
          finishSleepTimer("Sleep timer finished, so reading stopped.");
          return;
        }
        updateMediaMetadata();
        highlightSentence(j);
        scrollToSentence(j);
        updateProgressUI();
        persistPosition();
      },
      onWord: highlightByFraction,
      onDownloading: () => setPlayerNote("Downloading voice…"),
      onDone: (at) => {
        clearWordHighlight();
        if (state.isPlaying) speakSentence(at, true); // ends the document, or parks at a chapter
      },
      onPaused: () => {
        state.isPlaying = false;
        setPlayButton(false);
      },
      onResumed: () => {
        state.isPlaying = true;
        setPlayButton(true);
        announceSpeechClaim();
      },
      onError: (err) => {
        console.error("Voice error:", err);
        stopSpeech();
        showSpeechNotice(`That voice stopped: ${err.message}. Check your connection, or pick another voice.`);
      },
    },
  });
}

// The next couple of sentences that will actually be read.
function upcomingTexts(i, count) {
  const texts = [];
  const sentences = state.currentDoc.sentences;
  for (let j = i + 1; j < sentences.length && texts.length < count; j++) {
    if (isSkippedSentence(sentences[j])) continue;
    const text = spokenTextFor(j);
    if (text) texts.push(text);
  }
  return texts;
}

function speakNatural(i, spoken, voice) {
  const sentence = state.currentDoc.sentences[i];
  const rate = parseFloat(els["rate-slider"].value);
  const tokens = tokenizeWords(sentence.text);
  const length = tokens.reduce((n, t) => n + t.norm.length + 1, 0);

  // Only mention preparation if it takes long enough to notice.
  setPlayerNote.timer = setTimeout(() => { els["player-note"].textContent = "Preparing audio…"; }, 500);

  NaturalVoices.speak(
    { text: spoken, voice, rate, pause: sentence.type === "heading" ? 450 : 80 },
    {
      onstart: () => {
        setPlayerNote("");
        state.idx = i;
        updateMediaMetadata();
        highlightSentence(i);
        scrollToSentence(i);
        updateProgressUI();
        persistPosition();
      },
      // The model gives no word timings, so the highlight is paced by word length.
      onprogress: (fraction) => {
        let seen = 0;
        const token = tokens.find(t => (seen += t.norm.length + 1) >= fraction * length);
        if (token) showWordHighlight(i, token);
      },
      onend: () => {
        clearWordHighlight();
        if (state.isPlaying) speakSentence(i + 1, true);
      },
      onerror: (err) => {
        console.error("Natural voice error:", err);
        stopSpeech();
        showSpeechNotice(`The natural voice stopped: ${err.message}. Choose a voice under "This device" to keep listening.`);
      },
    });
  NaturalVoices.prefetch(upcomingTexts(i, 2), voice, rate);
}

function syncVoiceControls() {
  const fixedPitch = !!naturalVoiceId() || !!ownVoiceId();
  els["pitch-slider"].disabled = fixedPitch;
  els["pitch-setting"].classList.toggle("disabled", fixedPitch);
}

function showVoiceOffer() {
  els["voice-offer"].classList.remove("hidden");
}

els["voice-download"].addEventListener("click", async () => {
  els["voice-download"].disabled = true;
  els["voice-offer-bar"].classList.remove("hidden");
  els["voice-offer-text"].textContent = "Downloading natural voices…";
  try {
    await NaturalVoices.load((loaded, total) => {
      const pct = Math.round((loaded / total) * 100);
      els["voice-offer-fill"].style.width = pct + "%";
      els["voice-offer-text"].textContent = `Downloading natural voices… ${pct}%`;
    });
    els["voice-offer"].classList.add("hidden");
    const chosen = els["voice-offer"].dataset.voice || NaturalVoices.VOICES[0].id;
    localStorage.setItem("ra-voice-pref", `natural:${chosen}`);
    populateVoices();
    if (state.isPlaying) speakFrom(state.idx);
  } catch (err) {
    console.error(err);
    els["voice-offer-text"].textContent = `The download didn't finish (${err.message}). Check your connection and try again.`;
    els["voice-download"].disabled = false;
  }
});

els["voice-later"].addEventListener("click", () => {
  localStorage.setItem("ra-natural-declined", "1");
  els["voice-offer"].classList.add("hidden");
});

NaturalVoices.supported().then((ok) => {
  naturalAvailable = ok;
  if (!ok) return;
  populateVoices();
});

els["settings-btn"].addEventListener("click", () => els["settings-dialog"].showModal());

// ---------- Sleep timer ----------
const sleep = { endsAt: 0, timer: null, chapter: false };

function setSleepTimer(value) {
  clearInterval(sleep.timer);
  sleep.timer = null;
  sleep.endsAt = 0;
  sleep.chapter = false;
  els["sleep-left"].textContent = "";
  if (value === "chapter") {
    sleep.chapter = true;
    els["sleep-left"].textContent = "(chapter end)";
  } else if (Number(value) > 0) {
    sleep.endsAt = Date.now() + Number(value) * 60000;
    sleep.timer = setInterval(tickSleepTimer, 1000);
    tickSleepTimer();
  }
}

function tickSleepTimer() {
  const left = sleep.endsAt - Date.now();
  if (left <= 0) {
    finishSleepTimer("Sleep timer finished, so reading stopped.");
    return;
  }
  const total = Math.ceil(left / 1000);
  els["sleep-left"].textContent = `(${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")})`;
}

function finishSleepTimer(message) {
  els["sleep-select"].value = "0";
  setSleepTimer("0");
  stopSpeech();
  showSpeechNotice(message);
}

els["sleep-select"].addEventListener("change", () => {
  const stoppedAtChapter = sleep.chapter;
  setSleepTimer(els["sleep-select"].value);
  // Audio already made may run past (or stop short of) the chapter's end.
  if (state.isPlaying && ownVoiceId() && sleep.chapter !== stoppedAtChapter) speakFrom(state.idx);
});

// ---------- Jumping around ----------
function goToSentence(newIdx) {
  const wasPlaying = state.isPlaying;
  state.idx = newIdx;
  highlightSentence(newIdx);
  scrollToSentence(newIdx);
  updateProgressUI();
  persistPosition();
  if (wasPlaying && ownVoiceId() && PhoneVoices.seekTo(newIdx)) return;
  if (wasPlaying) speakFrom(newIdx);
}

const WORDS_PER_MINUTE = 175; // at 1.0x; only used to estimate how long sentences take
function estimateSeconds(s) {
  const words = s.text.split(/\s+/).length;
  return (words / (WORDS_PER_MINUTE * parseFloat(els["rate-slider"].value))) * 60;
}

// Moves roughly `seconds` of speech forward or back, ignoring skipped text.
function skipBySeconds(seconds) {
  const doc = state.currentDoc;
  if (!doc || !doc.sentences.length) return;
  const last = doc.sentences.length - 1;
  let j = state.idx;
  let acc = 0;
  if (seconds > 0) {
    while (j < last && acc < seconds) {
      if (!isSkippedSentence(doc.sentences[j])) acc += estimateSeconds(doc.sentences[j]);
      j++;
    }
  } else {
    while (j > 0 && acc < -seconds) {
      j--;
      if (!isSkippedSentence(doc.sentences[j])) acc += estimateSeconds(doc.sentences[j]);
    }
  }
  while (j < last && isSkippedSentence(doc.sentences[j])) j++;
  goToSentence(j);
}

els["back15-btn"].addEventListener("click", () => skipBySeconds(-15));
els["fwd15-btn"].addEventListener("click", () => skipBySeconds(15));

function speakFrom(i) {
  hardStopSpeech();
  const doc = state.currentDoc;
  if (!doc || i >= doc.sentences.length) {
    state.isPlaying = false;
    setPlayButton(false);
    return;
  }
  state.idx = i;
  state.isPlaying = true;
  setPlayButton(true);
  announceSpeechClaim();
  // iPhone and iPad want sound to start straight from the tap, with no delay.
  if (isIOS || ownVoiceId()) {
    speakSentence(i);
    return;
  }
  // Speaking in the same tick as cancel() is flaky on some Chrome/macOS builds
  // (the new utterance is silently dropped), so give the cancel a moment to land.
  const token = ++speakFrom.token;
  setTimeout(() => {
    if (token === speakFrom.token && state.isPlaying) speakSentence(i);
  }, 120);
}
speakFrom.token = 0;

// `auto` is true when playback advanced by itself (not from a button or click),
// which is what lets "one chapter at a time" stop at a chapter boundary.
function speakSentence(i, auto = false) {
  const doc = state.currentDoc;
  if (!doc) return;
  if (i >= doc.sentences.length) {
    state.isPlaying = false;
    setPlayButton(false);
    return;
  }

  if (auto && sleep.endsAt && Date.now() >= sleep.endsAt) {
    state.idx = i;
    updateProgressUI();
    persistPosition();
    finishSleepTimer("Sleep timer finished, so reading stopped.");
    return;
  }

  // Run past everything that's being skipped in one go (a reference list can be
  // hundreds of sentences) instead of saving a position for each one.
  if (isSkippedSentence(doc.sentences[i])) {
    let j = i;
    while (j < doc.sentences.length && isSkippedSentence(doc.sentences[j])) j++;
    speakSentence(j, true);
    return;
  }

  const chapter = state.chapterStarts.get(i);
  if (auto && chapter && (els["chapter-only"].checked || sleep.chapter)) {
    // Finished the chapter — park at the start of the next one, ready to resume.
    state.idx = i;
    highlightSentence(i);
    scrollToSentence(i);
    updateProgressUI();
    persistPosition();
    state.isPlaying = false;
    setPlayButton(false);
    if (sleep.chapter) finishSleepTimer("Sleep timer: stopped at the end of the chapter.");
    return;
  }

  const sentence = doc.sentences[i];
  const spoken = spokenTextFor(i);

  if (!spoken) {
    // Nothing left to say (skipped type, or a sentence that was entirely parenthetical) — move on.
    state.idx = i;
    highlightSentence(i);
    scrollToSentence(i);
    updateProgressUI();
    persistPosition();
    speakSentence(i + 1, true);
    return;
  }

  if (ownVoiceId()) {
    speakOwn(i);
    return;
  }

  if (naturalVoiceId()) {
    speakNatural(i, spoken, naturalVoiceId());
    return;
  }

  const wordTokens = tokenizeWords(sentence.text);
  let wordCursor = 0;

  const utter = new SpeechSynthesisUtterance(spoken);
  utter.rate = parseFloat(els["rate-slider"].value);
  utter.pitch = parseFloat(els["pitch-slider"].value);
  const voice = currentVoice();
  if (voice) utter.voice = voice;

  // A voice that never starts (and never reports an error) looks exactly like
  // "I pressed Play and nothing happened", so watch for that explicitly.
  let started = false;
  const generation = speechGeneration;
  const stale = () => generation !== speechGeneration;
  const watchdog = setTimeout(() => {
    if (!stale() && !started && state.isPlaying) recoverFromSilentVoice(i, "it never started");
  }, 4000);

  utter.onstart = () => {
    if (stale()) return;
    started = true;
    clearTimeout(watchdog);
    state.voiceFallbackTried = false;
    state.idx = i;
    updateMediaMetadata();
    highlightSentence(i);
    scrollToSentence(i);
    updateProgressUI();
    persistPosition();
  };

  utter.onboundary = (e) => {
    if (stale()) return;
    if (e.name && e.name !== "word") return;
    const word = e.charLength ? spoken.substr(e.charIndex, e.charLength) : (spoken.slice(e.charIndex).match(/^\S+/) || [""])[0];
    const w = normWord(word);
    if (!w) return;
    const limit = Math.min(wordTokens.length, wordCursor + 12);
    for (let k = wordCursor; k < limit; k++) {
      const t = wordTokens[k];
      if (t.norm === w || (w.length >= 3 && t.norm.startsWith(w))) {
        showWordHighlight(i, t);
        wordCursor = t.norm === w ? k + 1 : k;
        return;
      }
    }
  };

  utter.onend = () => {
    clearTimeout(watchdog);
    if (stale()) return;
    clearWordHighlight();
    if (!state.isPlaying) return;
    // A broken voice can report "finished" without ever speaking. Moving on
    // would race silently through the whole document.
    if (!started) recoverFromSilentVoice(i, "it finished without speaking");
    else speakSentence(i + 1, true);
  };

  utter.onerror = (e) => {
    clearTimeout(watchdog);
    if (stale()) return;
    if (e.error === "interrupted" || e.error === "canceled") return;
    console.error("Speech error:", e.error);
    if (state.isPlaying) recoverFromSilentVoice(i, e.error);
  };

  speakSentence.utterance = utter; // browsers can drop events from an unreferenced one
  speechSynthesis.speak(utter);
}

function showSpeechNotice(msg) {
  const el = els["speech-notice"];
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(showSpeechNotice.timer);
  showSpeechNotice.timer = setTimeout(() => el.classList.add("hidden"), 12000);
}

// Silently asks a voice to say one word, to learn whether it can start at all.
function probeVoiceStarts(voice, ms = 2500) {
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance("Test.");
    u.volume = 0;
    if (voice) u.voice = voice;
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      speechSynthesis.cancel();
      resolve(ok);
    };
    u.onstart = () => finish(true);
    u.onerror = () => finish(false);
    const timer = setTimeout(() => finish(false), ms);
    speechSynthesis.speak(u);
  });
}

const SPEECH_BLOCKED_MESSAGE =
  "Chrome isn't starting speech right now. That usually means another tab or window is already reading aloud " +
  "(or has reading paused) — another Read Aloud tab, the extension's player, or another website. Close or stop " +
  "that, then press Play. If you can't find it, quit Chrome completely and reopen it.";

// Speech didn't start. First work out WHY: if even a different built-in voice
// can't start, the voice isn't the problem — Chrome's shared speech queue is
// blocked by something else, and swapping voices would just be misleading.
// Otherwise switch (once) to a built-in voice and retry the same sentence.
async function recoverFromSilentVoice(i, reason) {
  hardStopSpeech();
  state.isPlaying = false;
  if (state.recovering) return;
  state.recovering = true;
  try {
    const current = currentVoice();
    const alt = !state.voiceFallbackTried && state.voices.find(v =>
      v.lang.startsWith("en") && v.localService !== false && !isFlakyVoice(v) &&
      voiceScore(v) >= 0 && (!current || v.voiceURI !== current.voiceURI));

    if (isIOS) {
      // A retry from a timer isn't a tap, which iPhone may ignore.
      setPlayButton(false);
      showSpeechNotice("The voice didn't start. Tap Play to try again. If it still doesn't, swipe Read Aloud closed, reopen it, or pick another voice.");
      return;
    }
    if (reason === "it never started" && !(await probeVoiceStarts(alt || current))) {
      setPlayButton(false);
      showSpeechNotice(SPEECH_BLOCKED_MESSAGE);
      return;
    }
    if (alt) {
      state.voiceFallbackTried = true;
      els["voice-select"].value = alt.voiceURI;
      showSpeechNotice(`The "${current ? current.name : "default"}" voice didn't work (${reason}), so I switched to "${alt.name}". You can pick a different voice below.`);
      speakFrom(i);
      return;
    }
    setPlayButton(false);
    showSpeechNotice(`Speech stopped (${reason}). Try choosing a different voice from the Voice menu, then press Play.`);
  } finally {
    state.recovering = false;
  }
}

function stopSpeech() {
  hardStopSpeech();
  state.isPlaying = false;
  setPlayButton(false);
}

function setPlayButton(playing) {
  els["play-btn"].innerHTML = `<svg class="i"><use href="#i-${playing ? "pause" : "play"}"/></svg>`;
  els["play-btn"].setAttribute("aria-label", playing ? "Pause" : "Play");
  updateMediaSession(playing);
}

// ---------- Headphone / media-key / lock-screen controls ----------
// Browsers only show media controls for a page that is playing real audio, and
// speech synthesis doesn't count, so a silent looping clip stands in for it. On
// iPhone/iPad, playing real audio is also meant to move the page onto the media
// channel, which the Silent switch doesn't mute.
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
let silentAudio = null;

function getSilentAudio() {
  if (silentAudio) return silentAudio;
  try {
    const seconds = 10, rate = 8000, n = seconds * rate;
    const buf = new ArrayBuffer(44 + n);
    const v = new DataView(buf);
    const tag = (o, str) => { for (let k = 0; k < str.length; k++) v.setUint8(o + k, str.charCodeAt(k)); };
    tag(0, "RIFF"); v.setUint32(4, 36 + n, true); tag(8, "WAVE"); tag(12, "fmt ");
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
    tag(36, "data"); v.setUint32(40, n, true);
    new Uint8Array(buf, 44).fill(128); // 8-bit silence
    silentAudio = new Audio(URL.createObjectURL(new Blob([buf], { type: "audio/wav" })));
    silentAudio.loop = true;
  } catch { silentAudio = null; }
  return silentAudio;
}

let lastMediaKey = "";
function updateMediaMetadata() {
  if (!("mediaSession" in navigator) || !state.currentDoc) return;
  const cur = currentChapterIndex();
  const artist = (cur >= 0 && state.currentDoc.chapters[cur]?.title) || "Read Aloud";
  const key = state.currentDoc.title + "|" + artist;
  if (key === lastMediaKey) return;
  lastMediaKey = key;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: state.currentDoc.title,
    artist,
    album: "Read Aloud",
    artwork: [
      { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  });
}

function updateMediaSession(playing) {
  if (!("mediaSession" in navigator)) return;
  navigator.mediaSession.playbackState = playing ? "playing" : "paused";
  const standIn = playing && !naturalVoiceId() && !ownVoiceId();
  const audio = standIn ? getSilentAudio() : silentAudio;
  if (audio) {
    if (standIn) audio.play().catch(() => {});
    else audio.pause();
  }
  if (playing) updateMediaMetadata();
}

if ("mediaSession" in navigator) {
  const handlers = {
    play: () => { if (!state.isPlaying) els["play-btn"].click(); },
    pause: () => { if (state.isPlaying) els["play-btn"].click(); },
    stop: () => stopSpeech(),
    previoustrack: () => els["prev-btn"].click(),
    nexttrack: () => els["next-btn"].click(),
    seekbackward: () => skipBySeconds(-15),
    seekforward: () => skipBySeconds(15),
  };
  Object.entries(handlers).forEach(([action, fn]) => {
    try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* action not supported here */ }
  });
}

els["play-btn"].addEventListener("click", () => {
  if (!state.currentDoc || !state.currentDoc.sentences.length) return;

  if (state.isPlaying) {
    // Pause: stop speaking but keep the place (see note on hardStopSpeech).
    state.isPlaying = false;
    if (ownVoiceId() && PhoneVoices.isActive()) PhoneVoices.pause(); // resumes mid-sentence
    else hardStopSpeech();
    setPlayButton(false);
  } else {
    // Safari 16.4+: ask for "playback" audio, which is meant to ignore the Silent switch.
    if (navigator.audioSession) {
      try { navigator.audioSession.type = "playback"; } catch { /* not allowed here */ }
    }
    if (ownVoiceId() && PhoneVoices.canResume(state.idx, ownVoiceKey())) {
      state.isPlaying = true;
      setPlayButton(true);
      announceSpeechClaim();
      PhoneVoices.resume();
      return;
    }
    speakFrom(state.idx);
    if (isIOS && !ownVoiceId() && !sessionStorage.getItem("ra-silent-hint")) {
      sessionStorage.setItem("ra-silent-hint", "1");
      showSpeechNotice("No sound? Turn off Silent Mode on your iPhone, then turn the volume up while it's reading.");
    }
  }
});

els["stop-btn"].addEventListener("click", () => {
  stopSpeech();
});

els["prev-btn"].addEventListener("click", () => {
  if (state.currentDoc) goToSentence(Math.max(0, state.idx - 1));
});

els["next-btn"].addEventListener("click", () => {
  const doc = state.currentDoc;
  if (doc) goToSentence(Math.min(doc.sentences.length - 1, state.idx + 1));
});

// Rate / pitch / voice changes: restart current sentence with new settings
els["rate-slider"].addEventListener("input", () => {
  els["rate-value"].textContent = parseFloat(els["rate-slider"].value).toFixed(1) + "×";
  localStorage.setItem("ra-rate", els["rate-slider"].value);
  if (ownVoiceId() && PhoneVoices.isActive()) PhoneVoices.setRate(parseFloat(els["rate-slider"].value));
  else if (state.isPlaying) speakFrom(state.idx);
});

els["pitch-slider"].addEventListener("input", () => {
  els["pitch-value"].textContent = parseFloat(els["pitch-slider"].value).toFixed(1);
  localStorage.setItem("ra-pitch", els["pitch-slider"].value);
  if (state.isPlaying) speakFrom(state.idx);
});

els["voice-select"].addEventListener("change", () => {
  const natural = naturalVoiceId();
  if (natural && !NaturalVoices.downloaded()) {
    // Ask before a large download; keep reading with the current voice meanwhile.
    els["voice-offer"].dataset.voice = natural;
    populateVoices();
    showVoiceOffer();
    return;
  }
  localStorage.setItem("ra-voice-pref", els["voice-select"].value);
  syncVoiceControls();
  if (natural) showSpeechNotice("Natural voices use a lot of graphics power. If the computer freezes or words repeat, pick a voice under \"This device\".");
  else NaturalVoices.unload();
  if (ownVoiceId()) speechSynthesis.cancel();
  else PhoneVoices.unload();
  state.voiceFallbackTried = false;
  if (state.isPlaying) speakFrom(state.idx);
});

els["skip-parens"].addEventListener("change", () => {
  localStorage.setItem("ra-skip-parens", els["skip-parens"].checked ? "1" : "0");
  if (state.isPlaying) speakFrom(state.idx);
});

els["skip-cites"].addEventListener("change", () => {
  localStorage.setItem("ra-skip-cites", els["skip-cites"].checked ? "1" : "0");
  if (state.isPlaying) speakFrom(state.idx);
});

els["skip-refs"].addEventListener("change", () => {
  localStorage.setItem("ra-skip-refs", els["skip-refs"].checked ? "1" : "0");
  updateSkipVisualState();
  if (state.isPlaying) speakFrom(state.idx);
});

els["skip-extras"].addEventListener("change", () => {
  localStorage.setItem("ra-skip-extras", els["skip-extras"].checked ? "1" : "0");
  updateSkipVisualState();
  if (state.isPlaying) speakFrom(state.idx);
});

// Scores voices so natural-sounding ones (Enhanced/Premium/Neural/network voices)
// are suggested first, and novelty/legacy compact voices (Zarvox, Bells, etc.)
// sort last. The Web Speech API can't add new voices — better ones usually have
// to be installed at the OS level — but we can default to the best one available.
const HIGH_QUALITY_HINTS = /enhanced|premium|neural|natural|hd|wavenet/i;
const NOVELTY_VOICE_NAMES = new Set([
  "Albert", "Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos", "Fred",
  "Good News", "Jester", "Junior", "Kathy", "Organ", "Ralph", "Superstar",
  "Trinoids", "Whisper", "Wobble", "Zarvox",
  // macOS's "Eloquence" set: very robotic
  "Eddy", "Flo", "Grandma", "Grandpa", "Reed", "Rocko", "Sandy", "Shelley",
]);

const ROBOTIC_VOICE_NAMES = new Set(["Eddy", "Flo", "Grandma", "Grandpa", "Reed", "Rocko", "Sandy", "Shelley"]);

// Chrome's "Google ..." voices are streamed from Google's servers: they need a
// connection, stall on long passages, and fail silently when something's off.
// They stay selectable, but are never the automatic default.
const isFlakyVoice = v => /^google\b/i.test(v.name);

function voiceScore(v) {
  let score = 0;
  if (HIGH_QUALITY_HINTS.test(v.name)) score += 100;
  if (isFlakyVoice(v)) score -= 60;
  if (NOVELTY_VOICE_NAMES.has(v.name.split(" (")[0].trim())) score -= 100;
  if (v.default) score += 5;
  return score;
}

// The natural voices turned out heavy enough to freeze a computer, so anyone who
// had one selected is moved back to a device voice, once.
if (!localStorage.getItem("ra-light-default")) {
  if ((localStorage.getItem("ra-voice-pref") || "").startsWith("natural:") || localStorage.getItem("ra-natural-ready")) {
    localStorage.removeItem("ra-voice-pref");
    localStorage.setItem("ra-voice-notice", "1"); // shown when a document is next opened
  }
  localStorage.setItem("ra-light-default", "1");
}

// Phones start on the app's own voices, which play with Silent Mode on. Anyone who
// had picked a built-in one there is moved over, once.
const isPhone = isIOS || /Android/.test(navigator.userAgent);
if (isPhone && !localStorage.getItem("ra-own-default")) {
  localStorage.removeItem("ra-voice-pref");
  localStorage.setItem("ra-own-default", "1");
}

function populateVoices() {
  state.voices = speechSynthesis.getVoices();
  const select = els["voice-select"];
  // "ra-voice-pref" only ever holds a voice the user picked themselves. (The old
  // "ra-voice" key also stored the automatic default, which baked a bad
  // default in permanently — so it's ignored and cleaned up.)
  localStorage.removeItem("ra-voice");
  const savedVoice = localStorage.getItem("ra-voice-pref");
  select.innerHTML = "";

  function addGroup(label, options) {
    if (!options.length) return;
    const group = document.createElement("optgroup");
    group.label = label;
    options.forEach(([value, text]) => group.appendChild(new Option(text, value)));
    select.appendChild(group);
  }

  const englishVoices = state.voices.filter(v => v.lang.startsWith("en"));
  const pool = englishVoices.length ? englishVoices : state.voices;
  const ranked = pool
    .map(v => ({ v, score: voiceScore(v) }))
    .sort((a, b) => b.score - a.score || a.v.name.localeCompare(b.v.name));
  // Only the handful worth choosing from (plus whatever was picked before).
  // iPhone shares very few voices with websites, so show all the usable ones there.
  let shown = ranked.filter(s => s.score >= 0).slice(0, isIOS ? 20 : 8);
  if (!shown.length) shown = ranked.slice(0, 8);
  const picked = ranked.find(s => s.v.voiceURI === savedVoice);
  if (picked && !shown.includes(picked)) shown.push(picked);
  const own = PhoneVoices.supported() ? PhoneVoices.VOICES.map(v => [`own:${v.id}`, `${v.name}, ${v.desc}`]) : [];
  if (isPhone) addGroup("Read Aloud voices", own);
  addGroup(isPhone ? "Built into this phone" : "This device", shown.map(({ v }) => [v.voiceURI, voiceLabel(v)]));
  if (isIOS) {
    const extra = ranked.filter(s => !shown.includes(s) && ROBOTIC_VOICE_NAMES.has(s.v.name.split(" (")[0].trim()));
    addGroup("More voices (sound robotic)", extra.map(({ v }) => [v.voiceURI, voiceLabel(v)]));
  }
  if (!isPhone) addGroup("Read Aloud voices", own);
  if (naturalAvailable) {
    addGroup("Natural voices (heavy on your computer)", NaturalVoices.VOICES.map(v => [`natural:${v.id}`, `${v.name}, ${v.desc}`]));
  }

  // A natural voice is only ever used when picked by hand.
  const has = value => [...select.options].some(o => o.value === value);
  if (savedVoice && has(savedVoice)) select.value = savedVoice;
  else if (isPhone && own.length) select.value = own[0][0];
  else if (shown.length) select.value = shown[0].v.voiceURI;
  syncVoiceControls();
}

const ACCENTS = { "en-US": "American", "en-GB": "British", "en-AU": "Australian", "en-IN": "Indian", "en-IE": "Irish", "en-ZA": "South African" };
function voiceLabel(v) {
  const name = v.name.replace(/\s*\(English[^)]*\)\)?/i, "").trim();
  const accent = ACCENTS[v.lang.replace("_", "-")];
  return accent ? `${name}, ${accent}` : name;
}

speechSynthesis.onvoiceschanged = populateVoices;

// ---------- Pronunciations dialog ----------
function renderPronunciations() {
  const list = els["pron-list"];
  list.innerHTML = "";
  if (!pronunciations.length) {
    const li = document.createElement("li");
    li.className = "pron-empty";
    li.textContent = "Nothing added yet.";
    list.appendChild(li);
    return;
  }
  pronunciations.forEach((p, n) => {
    const li = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = p.to ? `${p.from}  →  ${p.to}` : `${p.from}  →  (skipped)`;
    const del = document.createElement("button");
    del.className = "icon-btn";
    del.textContent = "Remove";
    del.addEventListener("click", () => {
      pronunciations.splice(n, 1);
      savePronunciations();
    });
    li.append(label, del);
    list.appendChild(li);
  });
}

function savePronunciations() {
  localStorage.setItem("ra-pron", JSON.stringify(pronunciations));
  compilePronunciations();
  renderPronunciations();
  if (state.isPlaying && ownVoiceId()) speakFrom(state.idx);
}

els["pron-btn"].addEventListener("click", () => {
  renderPronunciations();
  els["pron-dialog"].showModal();
});

els["pron-form"].addEventListener("submit", (e) => {
  e.preventDefault();
  const from = els["pron-from"].value.trim();
  if (!from) return;
  const to = els["pron-to"].value.trim();
  const existing = pronunciations.findIndex(p => p.from.toLowerCase() === from.toLowerCase());
  if (existing >= 0) pronunciations[existing] = { from, to };
  else pronunciations.push({ from, to });
  els["pron-from"].value = "";
  els["pron-to"].value = "";
  savePronunciations();
  els["pron-from"].focus();
});

// ---------- Keyboard shortcuts ----------
document.addEventListener("keydown", (e) => {
  if (els["reader-view"].classList.contains("hidden")) return;
  if (e.target.closest && e.target.closest("dialog")) return;
  if (e.target.tagName === "SELECT" || e.target.tagName === "INPUT") return;

  if (e.code === "Space") {
    e.preventDefault();
    els["play-btn"].click();
  } else if (e.code === "ArrowRight") {
    (e.shiftKey ? els["fwd15-btn"] : els["next-btn"]).click();
  } else if (e.code === "ArrowLeft") {
    (e.shiftKey ? els["back15-btn"] : els["prev-btn"]).click();
  }
});

// Save position when leaving the page
window.addEventListener("beforeunload", () => {
  if (state.currentDoc) {
    state.currentDoc.position = state.idx;
    // best-effort synchronous-ish save; IndexedDB is async but this still fires the write
    dbPut(state.currentDoc);
  }
});

// ---------- Init ----------
async function init() {
  initTheme();
  initFontSize();

  const savedRate = localStorage.getItem("ra-rate");
  if (savedRate) {
    els["rate-slider"].value = savedRate;
    els["rate-value"].textContent = parseFloat(savedRate).toFixed(1) + "×";
  }
  const savedPitch = localStorage.getItem("ra-pitch");
  if (savedPitch) {
    els["pitch-slider"].value = savedPitch;
    els["pitch-value"].textContent = parseFloat(savedPitch).toFixed(1);
  }
  els["skip-parens"].checked = localStorage.getItem("ra-skip-parens") === "1";
  els["skip-cites"].checked = localStorage.getItem("ra-skip-cites") !== "0"; // on unless turned off
  localStorage.removeItem("ra-anthropic-key"); // figure descriptions were removed; keep no key behind
  els["chapter-only"].checked = localStorage.getItem("ra-chapter-only") === "1";
  const savedSkipRefs = localStorage.getItem("ra-skip-refs");
  els["skip-refs"].checked = savedSkipRefs === null ? true : savedSkipRefs === "1";
  const savedSkipExtras = localStorage.getItem("ra-skip-extras");
  els["skip-extras"].checked = savedSkipExtras === null ? true : savedSkipExtras === "1";
  updateSkipVisualState();

  populateVoices();

  db = await openDB();
  state.docs = await dbGetAll();
  state.folders = await dbGetAllFolders();
  renderLibrary();
}

init();
