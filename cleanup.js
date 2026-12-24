// Text cleanup: joins sentences that a page turn cut in half, and leaves
// citations out of what gets spoken. Pure functions, no page access.
window.Cleanup = (() => {
  // ---------- Citations ----------
  const ITEM = "\\d{1,3}[a-z]?(?:\\s*[-–—]\\s*\\d{1,3}[a-z]?)?";
  const LIST_RE = new RegExp(`^${ITEM}(?:\\s*[,;]\\s*${ITEM})*$`);
  // "(see figure 2.3; 14, 20)": words worth keeping, then citation numbers.
  const TAIL_RE = new RegExp(`^(.*\\p{L}.*?)\\s*;\\s*${ITEM}(?:\\s*,\\s*${ITEM})*$`, "u");
  const AUTHOR_YEAR_RE = /^(?:(?:see|e\.g\.,?|cf\.)\s+)?(?!(?:January|February|March|April|May|June|July|August|September|October|November|December|Spring|Summer|Fall|Winter)\b)\p{Lu}[\p{L}'’\-]+(?:\s+et al\.?,?|\s+(?:and|&)\s+\p{Lu}[\p{L}'’\-]+,?|,)\s*(?:19|20)\d{2}[a-z]?$/u;
  // "Equation (2)" names an equation; it isn't a citation.
  const NAMES_A_NUMBER_RE = /\b(?:equations?|eq\.|formulas?)\s*$/i;

  function isNumberList(inner) {
    if (/^\d{1,3}(?:,\d{3})+$/.test(inner)) return false; // 12,000
    if (!LIST_RE.test(inner)) return false;
    // A lone range such as (8-12) is usually a value the sentence needs.
    return !/^\d+[a-z]?\s*[-–—]\s*\d+[a-z]?$/.test(inner);
  }

  function stripCitations(text) {
    // "(1) warm up, (2) lift" numbers a list; keep those.
    const numberedList = /\(1\)\s+\p{L}/u.test(text) && /\(2\)\s+\p{L}/u.test(text);
    const drop = (whole, group, at, source) => {
      const inner = group.trim();
      if (isNumberList(inner)) {
        if (whole[0] === "(" && /^\d{1,2}$/.test(inner) && NAMES_A_NUMBER_RE.test(source.slice(0, at))) return whole;
        if (numberedList && /^\d$/.test(inner) && /^\s+\p{L}/u.test(source.slice(at + whole.length))) return whole;
        return "";
      }
      if (inner && inner.split(/\s*;\s*/).every(part => AUTHOR_YEAR_RE.test(part))) return "";
      const tail = inner.match(TAIL_RE);
      if (tail) return whole[0] + tail[1] + whole.slice(-1);
      return whole;
    };
    // Square brackets first, so "(match demands [13])" loses its number too.
    const out = text.replace(/\[([^\[\]]*)\]/g, drop).replace(/\(([^()]*)\)/g, drop);
    if (out === text) return text;
    return out.replace(/\s+([)\]])/g, "$1").replace(/\s+([,.;:!?])(?!\d)/g, "$1").replace(/\s{2,}/g, " ").trim();
  }

  // A compound split over a line ("like- minded") reads with a stumble.
  function healHyphens(text) {
    return text.replace(/(\p{Ll})- (?!(?:and|or|to|versus|vs)\b)(?=\p{Ll})/gu, "$1-");
  }

  // "Figure 4.3a shows..." is a sentence about a figure, not its caption.
  const MENTION_RE = /^(?:Figure|Fig\.|Table)\s*\d+(?:\.\d+)?[a-z]?(?:\s*\([^)]*\))?\s+(?:shows?|depicts?|presents?|illustrates?|provides?|offers?|displays?|visuali[sz]es?|describes?|demonstrates?|summari[sz]es?|outlines?|highlights?|represents?|reveals?|contains?|gives?|is|are|was|and|can|also)\b/;

  // ---------- Sentences cut in half ----------
  const ENDS_RE = /[.!?:]["”’')\]]*$/;
  const UNFINISHED_RE = /(?:[,;(\[\-–—]|\b(?:the|a|an|of|and|or|to|in|on|for|with|by|from|as|at|is|are|was|were|be|that|which|than|their|its|this|these|after|before|between|among|during|into|over|through|under|within|without|per|see|such|each|both|when|while|if|not|more|most|can|may|will|should|including|figure|table))$/i;
  // The tail of a sentence on a line of its own: "figure 3.4).", "5.3.", "base from which".
  const TAIL_LINE_RE = /^(?:\p{Ll}|\d+\.\d+[.)]|[\d\s,;\-–]+\)|\(\d{1,3}[a-z]?(?:\s*[,;\-–]\s*\d{1,3}[a-z]?)*\)\.|\)\.)/u;
  const CARRIES_ON_RE = /^(?:\p{Ll}|[(\[,;:)\]%])/u;
  // The second half of "(12, 26, | 18)." on a line of its own.
  const CLOSER_RE = /^[\d\s,;\-–]*\d\)[.,;:]?$/;
  const MAX_JOINED = 600; // very long utterances stall some voices
  const INTERRUPTIONS = new Set(["boilerplate", "caption"]); // page numbers, headers, figures

  const isOpen = text => text.lastIndexOf("(") > text.lastIndexOf(")");

  // A line such as "figure 4.4. Run-based..." in the middle of a paragraph was
  // once mistaken for a figure caption, hiding the text after it.
  function restoreFalseCaptions(sentences) {
    const starts = /^(?:figure|fig\.|table)\s*\d/; // lower case: mid-sentence
    const realCaption = /^(?:FIGURE|TABLE|Figure|Table|Fig\.)\s*\d/;
    sentences.forEach((s, i) => {
      if (s.type !== "caption") return;
      if (!MENTION_RE.test(s.text)) {
        if (!starts.test(s.text)) return;
        let k = i - 1;
        while (k >= 0 && sentences[k].type === "boilerplate") k--;
        const before = sentences[k];
        if (!before || before.type !== "body" || ENDS_RE.test(before.text)) return;
      }
      s.type = "body";
      // The lines wrongly taken as the rest of that "caption".
      for (let j = i + 1; j <= i + 5 && sentences[j]?.type === "caption" && !realCaption.test(sentences[j].text); j++) {
        sentences[j].type = "body";
      }
    });
  }

  // Returns the new list and, for every old position, where it ended up (so the
  // reading position, notes and chapters can follow).
  function joinSplitSentences(input) {
    const list = input.map((s, i) => ({ ...s, from: [i] }));
    restoreFalseCaptions(list);
    const gone = new Set();

    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (gone.has(i) || a.type !== "body") continue;
      for (let j = i + 1; j < list.length && j - i <= 400; j++) {
        if (gone.has(j)) continue;
        const b = list[j];
        if (b.page - a.page > 2) break;
        // "e." + "g., athletes" was one abbreviation split in two.
        const abbreviation = /(?:^|[\s(])[ei]\.$/.test(a.text) && /^[ge]\./.test(b.text);
        const closes = isOpen(a.text) && CLOSER_RE.test(b.text);
        // Mistaken for a page footer: it directly follows, on the same page.
        const last = list[a.from[a.from.length - 1]];
        const tail = INTERRUPTIONS.has(b.type) && j === a.from[a.from.length - 1] + 1 && b.page === last.page &&
          !ENDS_RE.test(a.text) && TAIL_LINE_RE.test(b.text) &&
          (ENDS_RE.test(b.text) || isOpen(a.text) || UNFINISHED_RE.test(a.text));
        if (INTERRUPTIONS.has(b.type) && !closes && !tail) continue;
        if (!abbreviation && !closes && !tail) {
          if (b.type !== "body" || ENDS_RE.test(a.text)) break;
          if (!CARRIES_ON_RE.test(b.text) && !UNFINISHED_RE.test(a.text)) break;
        }
        if (a.text.length + b.text.length > MAX_JOINED) break;
        const glue = abbreviation || (/\p{L}-$/u.test(a.text) && /^\p{Ll}/u.test(b.text)) ? "" : " ";
        a.text += glue + b.text;
        a.from.push(...b.from);
        gone.add(j);
      }
    }

    const sentences = [];
    const map = new Array(input.length);
    list.forEach((s, i) => {
      if (gone.has(i)) return;
      const { from, ...sentence } = s;
      from.forEach(old => { map[old] = sentences.length; });
      sentences.push(sentence);
    });
    return { sentences, map };
  }

  return { stripCitations, healHyphens, joinSplitSentences, isOpen, CLOSER_RE, TAIL_LINE_RE, MENTION_RE };
})();
