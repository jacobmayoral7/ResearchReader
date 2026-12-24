// Figures in the reading pane, and notes. Loaded after app.js.

// ---------- Figures in the text ----------
function decorateFigures(doc) {
  const pane = els["reading-pane"];
  const sentenceEl = i => document.getElementById(`sent-${i}`);

  // Documents added before pictures were kept have no saved file to take them from.
  if (!doc.hasFile && !doc.figures && doc.totalPages > 1) {
    const banner = document.createElement("div");
    banner.className = "attach-banner";
    banner.innerHTML = `<span>Pictures weren't saved for this document.</span>
      <label class="btn">Add the PDF again<input type="file" accept="application/pdf" hidden /></label>`;
    banner.querySelector("input").addEventListener("change", e => attachPdf(doc, e.target.files[0]));
    pane.prepend(banner);
    return;
  }

  if (doc.hasFile) {
    pane.querySelectorAll(".page-marker").forEach(marker => {
      const page = Number(marker.textContent.replace(/\D/g, ""));
      const button = document.createElement("button");
      button.textContent = `Show page ${page}`;
      button.addEventListener("click", () => openViewer(doc, { page, rect: null }));
      marker.textContent = "";
      marker.appendChild(button);
    });
  }

  if (!doc.figures || !doc.figures.length) return;
  // A web page has no real pages; the numbers only hold pictures in place.
  if (doc.figures[0].url) pane.querySelectorAll(".page-marker").forEach(m => m.remove());

  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      observer.unobserve(entry.target);
      fillFigure(doc, entry.target);
    });
  }, { root: pane, rootMargin: "900px 0px" });
  Figures.setObserver(observer);

  pane.querySelectorAll(".type-caption").forEach(el => {
    if (/^\s*(?:figure|fig\.?|table)\s*\d/i.test(el.textContent)) el.classList.add("figure-caption");
  });

  const onPage = new Map(); // page -> sentence indexes
  doc.sentences.forEach((s, i) => {
    if (!onPage.has(s.page)) onPage.set(s.page, []);
    onPage.get(s.page).push(i);
  });
  const lastPlaced = new Map(); // anchor element -> last thing put after it

  doc.figures.forEach(figure => {
    const box = document.createElement("figure");
    box.className = "fig";
    const frame = document.createElement("button");
    frame.className = "fig-frame";
    frame.title = "Enlarge";
    frame.setAttribute("aria-label", `Picture on page ${figure.page}`);
    if (figure.rect) {
      const [x0, y0, x1, y1] = figure.rect;
      frame.style.aspectRatio = `${x1 - x0} / ${y1 - y0}`;
      frame.style.width = `min(100%, ${Math.round((x1 - x0) * 1.6)}px)`;
    }
    frame.addEventListener("click", () => openViewer(doc, figure));
    box.appendChild(frame);
    box.figure = figure;
    placeFigure(doc, pane, box, onPage, lastPlaced);
    Describe.attach(doc, box);
    if (figure.url) frame.appendChild(webImage(figure));
    else observer.observe(box);
  });
}

// Puts a picture after the sentence holding the text that sat above it on the page.
function placeFigure(doc, pane, box, onPage, lastPlaced) {
  const { page, after, url } = box.figure;
  const own = onPage.get(page) || [];
  let index = null;
  if (url) index = own.length ? own[own.length - 1] : null;
  else if (after) {
    // The sentence may have started on the page before.
    const nearby = [...(onPage.get(page - 1) || []).slice(-3), ...own];
    for (const tail of [after, after.slice(-12)]) {
      let text = "";
      const ends = nearby.map(i => (text += doc.sentences[i].text + " ").length);
      const at = text.indexOf(tail);
      if (at < 0) continue;
      index = nearby[ends.findIndex(end => end >= at + tail.length)] ?? nearby[nearby.length - 1];
      break;
    }
    if (index === null && own.length) index = own[own.length - 1];
  }
  // Where the figure falls in the reading, for its spoken description.
  const later = doc.sentences.findIndex(s => s.page > page);
  box.figure.anchor = index ?? own[0] ?? (later >= 0 ? later : doc.sentences.length - 1);

  if (url && box.figure.caption && index !== null) {
    // On web pages the picture goes above its own caption.
    pane.insertBefore(box, document.getElementById(`sent-${index}`));
  } else if (index !== null) {
    const anchor = document.getElementById(`sent-${index}`);
    (lastPlaced.get(anchor) || anchor).after(box);
    lastPlaced.set(anchor, box);
  } else if (own.length) {
    pane.insertBefore(box, document.getElementById(`sent-${own[0]}`)); // top of the page
  } else {
    const later = doc.sentences.findIndex(s => s.page > page);
    pane.insertBefore(box, later >= 0 ? document.getElementById(`sent-${later}`) : null);
  }
}

function webImage(figure) {
  const img = document.createElement("img");
  img.loading = "lazy";
  img.referrerPolicy = "no-referrer";
  img.alt = figure.caption || "";
  img.src = figure.url;
  return img;
}

async function fillFigure(doc, box) {
  const figure = box.figure;
  const frame = box.querySelector(".fig-frame");
  try {
    const url = await Figures.render(doc.id, figure.page, figure.rect, frame.clientWidth || 600);
    if (!url || !box.isConnected) return;
    const img = document.createElement("img");
    img.alt = `Picture from page ${figure.page}`;
    img.src = url;
    frame.appendChild(img);
  } catch (err) {
    console.warn("Couldn't draw a figure:", err);
    box.remove();
  }
}

async function openViewer(doc, figure) {
  if (state.isPlaying) els["play-btn"].click();
  const dialog = document.getElementById("viewer-dialog");
  const body = document.getElementById("viewer-body");
  const whole = document.getElementById("viewer-whole");
  body.innerHTML = "";
  document.getElementById("viewer-title").textContent = `Page ${figure.page}`;
  whole.classList.toggle("hidden", !(figure.rect && doc.hasFile));
  whole.onclick = () => openViewer(doc, { page: figure.page, rect: null });
  if (!dialog.open) dialog.showModal();
  const img = figure.url ? webImage(figure)
    : Object.assign(document.createElement("img"), { src: await Figures.render(doc.id, figure.page, figure.rect, 1100) || "", alt: `Page ${figure.page}` });
  body.replaceChildren(img);
}

// Adds pictures to a document that was saved without them.
async function attachPdf(doc, file) {
  if (!file) return;
  els["upload-progress"].classList.remove("hidden");
  setPlayerNote("Finding pictures…");
  try {
    file = await readIntoMemory(file);
    const fresh = await extractPdf(file);
    if (fresh.totalPages !== doc.totalPages) {
      alert(`That file has ${fresh.totalPages} pages, but this document has ${doc.totalPages}. Pick the same PDF.`);
      return;
    }
    // Keep the saved sentences (notes and your place point at them) and take
    // only the page numbers from this reading.
    let next = 0;
    doc.sentences.forEach(s => {
      for (let k = next; k < Math.min(next + 60, fresh.sentences.length); k++) {
        if (fresh.sentences[k].text !== s.text) continue;
        s.page = fresh.sentences[k].page;
        next = k + 1;
        break;
      }
    });
    await dbPutFile(doc.id, file);
    doc.hasFile = true;
    doc.figures = fresh.figures;
    (doc.notes || []).forEach(n => { n.page = doc.sentences[n.index].page; });
    await dbPut(doc);
    openReader(doc.id);
  } catch (err) {
    console.error(err);
    alert(err.name === "NotReadableError" ? BLOCKED_FILE_MESSAGE : `Couldn't add the pictures: ${err.message}`);
  } finally {
    els["upload-progress"].classList.add("hidden");
    setPlayerNote("");
  }
}

// ---------- Notes ----------
const noteEls = {};
["note-btn", "note-dialog", "note-quote", "note-text", "note-save", "note-remove", "notes-btn", "notes-count",
  "notes-dialog", "notes-list", "notes-copy", "notes-download", "viewer-dialog"]
  .forEach(id => { noteEls[id] = document.getElementById(id); });

let editing = null; // { index, resume }

const notesFor = doc => doc.notes || (doc.notes = []);

function markNotes(doc) {
  const pane = els["reading-pane"];
  pane.querySelectorAll(".margin-note").forEach(n => n.remove());
  pane.querySelectorAll(".noted").forEach(n => n.classList.remove("noted"));
  notesFor(doc).forEach(note => {
    const sentence = document.getElementById(`sent-${note.index}`);
    if (!sentence) return;
    sentence.classList.add("noted");
    if (note.text) {
      const aside = document.createElement("button");
      aside.className = "margin-note";
      aside.textContent = note.text;
      aside.title = "Edit note";
      aside.addEventListener("click", () => editNote(note.index));
      sentence.after(aside);
    }
  });
  noteEls["notes-count"].textContent = doc.notes.length ? ` ${doc.notes.length}` : "";
}

function editNote(index) {
  const doc = state.currentDoc;
  if (!doc || !doc.sentences[index]) return;
  const resume = state.isPlaying;
  if (resume) els["play-btn"].click(); // pause while typing
  const note = notesFor(doc).find(n => n.index === index);
  editing = { index, resume };
  noteEls["note-quote"].textContent = doc.sentences[index].text;
  noteEls["note-text"].value = note ? note.text : "";
  noteEls["note-remove"].classList.toggle("hidden", !note);
  noteEls["note-save"].textContent = note ? "Save changes" : "Save note";
  noteEls["note-dialog"].showModal();
  noteEls["note-text"].focus();
}

function storeNote(text) {
  const doc = state.currentDoc;
  const { index } = editing;
  const existing = notesFor(doc).find(n => n.index === index);
  if (text === null) doc.notes = doc.notes.filter(n => n !== existing);
  else if (existing) existing.text = text;
  else {
    doc.notes.push({ index, text, quote: doc.sentences[index].text, page: doc.sentences[index].page, created: Date.now() });
    doc.notes.sort((a, b) => a.index - b.index);
  }
  dbPut(doc);
  markNotes(doc);
  noteEls["note-dialog"].close();
}

noteEls["note-save"].addEventListener("click", () => storeNote(noteEls["note-text"].value.trim()));
noteEls["note-remove"].addEventListener("click", () => storeNote(null));
noteEls["note-text"].addEventListener("keydown", e => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) noteEls["note-save"].click();
});
noteEls["note-dialog"].addEventListener("close", () => {
  if (editing?.resume && state.currentDoc) els["play-btn"].click();
  editing = null;
});
noteEls["note-btn"].addEventListener("click", () => editNote(state.idx));
els["reading-pane"].addEventListener("dblclick", e => {
  const sentence = e.target.closest(".sentence");
  if (sentence) editNote(Number(sentence.id.slice(5)));
});
document.addEventListener("keydown", e => {
  if (e.key !== "n" || e.metaKey || e.ctrlKey || e.altKey) return;
  if (els["reader-view"].classList.contains("hidden")) return;
  if (e.target.closest && e.target.closest("dialog, input, textarea, select")) return;
  e.preventDefault();
  editNote(state.idx);
});

// ---------- All notes ----------
function notesAsText(doc) {
  const lines = [`# Notes: ${doc.title}`, ""];
  notesFor(doc).forEach(n => {
    lines.push(`Page ${n.page}`, `> ${n.quote}`);
    if (n.text) lines.push("", n.text);
    lines.push("");
  });
  return lines.join("\n");
}

function renderNotes() {
  const doc = state.currentDoc;
  const list = noteEls["notes-list"];
  list.innerHTML = "";
  const notes = notesFor(doc);
  noteEls["notes-copy"].disabled = noteEls["notes-download"].disabled = !notes.length;
  if (!notes.length) {
    const li = document.createElement("li");
    li.className = "notes-empty";
    li.textContent = "No notes yet. While reading, press the bookmark button (or N), or double-click a sentence.";
    list.appendChild(li);
    return;
  }
  notes.forEach(note => {
    const li = document.createElement("li");
    const go = document.createElement("button");
    go.className = "note-jump";
    const page = Object.assign(document.createElement("small"), { textContent: `Page ${note.page}` });
    const quote = Object.assign(document.createElement("q"), { textContent: note.quote });
    go.append(page, quote);
    if (note.text) go.append(Object.assign(document.createElement("p"), { textContent: note.text }));
    go.addEventListener("click", () => {
      noteEls["notes-dialog"].close();
      jumpToSentence(note.index);
      scrollToSentence(note.index);
    });
    const edit = Object.assign(document.createElement("button"), { className: "text-btn", textContent: "Edit" });
    edit.addEventListener("click", () => {
      noteEls["notes-dialog"].close();
      editNote(note.index);
    });
    li.append(go, edit);
    list.appendChild(li);
  });
}

noteEls["notes-btn"].addEventListener("click", () => {
  if (!state.currentDoc) return;
  renderNotes();
  noteEls["notes-dialog"].showModal();
});
noteEls["notes-copy"].addEventListener("click", async () => {
  await navigator.clipboard.writeText(notesAsText(state.currentDoc));
  noteEls["notes-copy"].textContent = "Copied";
  setTimeout(() => { noteEls["notes-copy"].textContent = "Copy all"; }, 1500);
});
noteEls["notes-download"].addEventListener("click", () => {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([notesAsText(state.currentDoc)], { type: "text/markdown" }));
  link.download = `Notes - ${state.currentDoc.title.replace(/[\\/:*?"<>|]+/g, " ").slice(0, 80)}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
