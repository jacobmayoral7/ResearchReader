// Figure descriptions: Claude looks at a picture and says what it shows. Uses
// the reader's own Anthropic API key, kept only in this browser. Nothing is
// sent until a description is asked for.
window.Describe = (() => {
  const SDK_URL = "https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.25.0/+esm";
  const MODEL = "claude-opus-5-6";
  const KEY = "ra-anthropic-key";
  const READ = "ra-figures-aloud";
  const SYSTEM = [
    "You describe figures for a student who is listening to their reading instead of looking at the page.",
    "Say what kind of figure it is and what it shows, then the main takeaway. Include the axis labels, values, stages or relationships someone needs to understand the point. Mention colors and layout only where they carry meaning. If it is a table, say what it compares and give the most important entries rather than every cell.",
    "Write two to six plain spoken sentences with no markdown, lists, headings or symbols that are awkward to hear. Do not start with 'This image' and do not repeat the caption word for word. If part of it is too small to read, say so rather than guessing.",
  ].join("\n\n");

  let version = 0; // changes when what gets read aloud changes
  let sdk = null;
  let batch = null; // the running "describe this chapter" job

  const key = () => localStorage.getItem(KEY) || "";
  const readsAloud = () => localStorage.getItem(READ) !== "0";

  // ---------- Asking ----------
  async function imageBlock(doc, figure) {
    if (figure.url) return { type: "image", source: { type: "url", url: figure.url } };
    const url = await Figures.render(doc.id, figure.page, figure.rect, 800);
    if (!url) throw new Error("The saved PDF for this document is missing.");
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 1568 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(img, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL("image/jpeg", 0.9).split(",")[1];
    return { type: "image", source: { type: "base64", media_type: "image/jpeg", data } };
  }

  // The caption and the text around the figure, so the description uses the
  // book's own terms.
  function contextFor(doc, figure) {
    const S = doc.sentences;
    const start = S.findIndex(s => s.page === figure.page && s.type === "caption" && /^(?:figure|fig\.|table)\s*\d/i.test(s.text));
    let caption = figure.caption || "";
    for (let i = start; !figure.caption && i >= 0 && i < start + 4 && S[i]?.type === "caption"; i++) caption += `${S[i].text} `;
    const at = figure.anchor ?? Math.max(0, S.findIndex(s => s.page === figure.page));
    const nearby = S.slice(Math.max(0, at - 4), at + 5).filter(s => s.type === "body").map(s => s.text).join(" ");
    return [caption && `Caption: ${caption.slice(0, 600)}`, nearby && `Text near it: ${nearby.slice(0, 1200)}`, "Describe the figure."]
      .filter(Boolean).join("\n\n");
  }

  function explain(err) {
    if (err instanceof sdk.AuthenticationError) return "That API key wasn't accepted. Check it under Settings.";
    if (err instanceof sdk.PermissionDeniedError) return "That API key isn't allowed to do this. Check it in your Anthropic account.";
    if (err instanceof sdk.RateLimitError) return "Too many requests just now. Wait a minute and try again.";
    if (err instanceof sdk.APIConnectionError) return "Couldn't reach Anthropic. Check your connection.";
    if (/credit balance/i.test(err.message)) return "Your Anthropic account is out of credit.";
    return `Couldn't describe this one: ${err.message}`;
  }

  async function ask(doc, figure) {
    const image = await imageBlock(doc, figure);
    if (!sdk) {
      try { sdk = (await import(SDK_URL)).default; }
      catch { throw new Error("Couldn't load the AI library. Check your connection."); }
    }
    const client = new sdk({ apiKey: key(), dangerouslyAllowBrowser: true });
    let message;
    try {
      message = await client.beta.messages.stream({
        model: MODEL,
        max_tokens: 16000,
        output_config: { effort: "low" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: SYSTEM,
        messages: [{ role: "user", content: [image, { type: "text", text: contextFor(doc, figure) }] }],
      }).finalMessage();
    } catch (err) {
      throw Object.assign(new Error(explain(err)), { stop: !(err instanceof sdk.BadRequestError) });
    }
    if (message.stop_reason === "refusal") throw new Error("Claude declined to describe this one.");
    const text = message.content.filter(b => b.type === "text").map(b => b.text).join(" ").replace(/\s+/g, " ").trim();
    if (!text) throw new Error("No description came back. Try again.");
    return text;
  }

  async function describe(doc, figure) {
    figure.description = await ask(doc, figure);
    version++;
    await dbPut(doc);
  }

  // ---------- Under each figure ----------
  // The first sentence after the figure that will actually be read; the
  // description is spoken along with it.
  function spokenAt(doc, figure) {
    let j = figure.anchor;
    while (j < doc.sentences.length && isSkippedSentence(doc.sentences[j])) j++;
    return j;
  }

  function spokenAfter(i) {
    const doc = state.currentDoc;
    if (!doc?.figures || !readsAloud()) return "";
    return doc.figures
      .filter(f => f.description && f.anchor != null && f.anchor <= i && spokenAt(doc, f) === i)
      .map(f => `Figure description: ${f.description}`)
      .join(" ");
  }

  function attach(doc, box) {
    const figure = box.figure;
    box.querySelector(".fig-ai")?.remove();
    const row = document.createElement("div");
    row.className = "fig-ai";
    const button = (label, onClick) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "text-btn";
      el.textContent = label;
      el.addEventListener("click", onClick);
      return el;
    };
    const run = async trigger => {
      if (!key()) return openKey();
      trigger.disabled = true;
      trigger.textContent = "Looking at the figure…";
      row.querySelector(".fig-error")?.remove();
      try {
        await describe(doc, figure);
        attach(doc, box);
      } catch (err) {
        console.warn(err);
        trigger.disabled = false;
        trigger.textContent = "Try again";
        row.append(Object.assign(document.createElement("p"), { className: "fig-error", textContent: err.message }));
      }
    };
    if (figure.description) {
      row.append(
        Object.assign(document.createElement("p"), { className: "fig-text", textContent: figure.description }),
        button("Listen from here", () => {
          const j = spokenAt(doc, figure);
          if (j < doc.sentences.length) speakFrom(j);
        }),
        button("Describe again", e => run(e.currentTarget)),
      );
    } else {
      row.append(button("Describe this figure", e => run(e.currentTarget)));
    }
    box.append(row);
  }

  // ---------- Settings ----------
  const el = id => document.getElementById(id);

  function chapterFigures() {
    const doc = state.currentDoc;
    if (!doc?.figures?.length) return [];
    const chapters = doc.chapters || [];
    const n = currentChapterIndex();
    const from = n >= 0 ? chapters[n].sentenceIndex : 0;
    const to = chapters[n + 1]?.sentenceIndex ?? doc.sentences.length;
    return doc.figures.filter(f => !f.description && f.anchor >= from && f.anchor < to);
  }

  function refresh() {
    el("ai-key-btn").textContent = key() ? "Change key" : "Add key";
    el("ai-read").checked = readsAloud();
    if (batch) return;
    const count = chapterFigures().length;
    el("ai-chapter").classList.toggle("hidden", !state.currentDoc?.figures?.length);
    el("ai-chapter-note").textContent = count
      ? `${count} without a description, about ${Math.max(1, Math.round(count * 1.5))}¢`
      : "Nothing left to describe here";
    el("ai-chapter-btn").textContent = "Describe all";
    el("ai-chapter-btn").disabled = !count;
  }

  async function describeChapter() {
    if (batch) { batch.stopped = true; return; }
    if (!key()) return openKey();
    const doc = state.currentDoc;
    const figures = chapterFigures();
    const job = (batch = { stopped: false });
    el("ai-chapter-btn").textContent = "Stop";
    let done = 0;
    let problem = "";
    for (const figure of figures) {
      if (job.stopped || state.currentDoc !== doc) break;
      el("ai-chapter-note").textContent = `Describing ${done + 1} of ${figures.length}…`;
      try {
        await describe(doc, figure);
        done++;
        document.querySelectorAll("figure.fig").forEach(box => { if (box.figure === figure) attach(doc, box); });
      } catch (err) {
        console.warn(err);
        problem = err.message;
        if (err.stop) break; // a bad key or no credit will fail for every one
      }
    }
    batch = null;
    refresh();
    if (problem) el("ai-chapter-note").textContent = problem;
  }

  function openKey() {
    el("key-input").value = "";
    el("key-remove").classList.toggle("hidden", !key());
    el("key-dialog").showModal();
  }

  el("ai-key-btn").addEventListener("click", openKey);
  el("ai-chapter-btn").addEventListener("click", describeChapter);
  el("settings-btn").addEventListener("click", refresh);
  el("ai-read").addEventListener("change", () => {
    localStorage.setItem(READ, el("ai-read").checked ? "1" : "0");
    version++;
  });
  el("key-form").addEventListener("submit", e => {
    e.preventDefault();
    const value = el("key-input").value.trim();
    if (!value) return;
    localStorage.setItem(KEY, value);
    el("key-input").value = "";
    el("key-dialog").close();
    refresh();
  });
  el("key-remove").addEventListener("click", () => {
    localStorage.removeItem(KEY);
    el("key-dialog").close();
    refresh();
  });

  return { attach, spokenAfter, version: () => version };
})();
