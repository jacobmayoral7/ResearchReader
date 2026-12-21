// Pictures and figures. At upload, find where each page draws its images; while
// reading, cut those regions out of the saved PDF and show them in the text. They
// are never read aloud. Any page can also be opened whole, which covers charts and
// tables drawn as vector shapes.
window.Figures = (() => {
  const CAPTION_RE = /^(?:figure|fig\.?)\s*\d+/i;

  // ---------- Finding images ----------
  async function findOnPage(page, pageNum) {
    const OPS = pdfjsLib.OPS;
    const { fnArray, argsArray } = await page.getOperatorList();
    const paint = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat, OPS.paintJpegXObject].filter(Boolean));
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    const rects = [];

    for (let k = 0; k < fnArray.length; k++) {
      const fn = fnArray[k];
      const args = argsArray[k];
      if (fn === OPS.save) stack.push(ctm);
      else if (fn === OPS.restore) ctm = stack.pop() || ctm;
      else if (fn === OPS.transform) ctm = pdfjsLib.Util.transform(ctm, args);
      else if (fn === OPS.paintFormXObjectBegin) {
        stack.push(ctm);
        if (args && args[0]) ctm = pdfjsLib.Util.transform(ctm, args[0]);
      } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
      else if (paint.has(fn)) {
        // An image fills the unit square under the current transform.
        const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(p => pdfjsLib.Util.applyTransform(p, ctm));
        const xs = corners.map(c => c[0]);
        const ys = corners.map(c => c[1]);
        rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
      }
    }

    const [x0, y0, x1, y1] = page.view;
    const pageArea = (x1 - x0) * (y1 - y0);
    return mergeTouching(rects)
      .map(r => [Math.max(r[0], x0), Math.max(r[1], y0), Math.min(r[2], x1), Math.min(r[3], y1)])
      .filter(r => r[2] - r[0] >= 80 && r[3] - r[1] >= 60)
      // A picture covering the whole page is a scan or a background, not a figure.
      .filter(r => (r[2] - r[0]) * (r[3] - r[1]) < pageArea * 0.85)
      .map(r => ({ page: pageNum, rect: r.map(v => Math.round(v * 10) / 10) }));
  }

  // Some PDFs slice one picture into strips; join rectangles that touch.
  function mergeTouching(rects, gap = 4) {
    const out = rects.map(r => r.slice()).slice(0, 400);
    let merged = true;
    while (merged) {
      merged = false;
      for (let i = 0; i < out.length; i++) {
        for (let j = out.length - 1; j > i; j--) {
          const a = out[i], b = out[j];
          if (a[0] <= b[2] + gap && b[0] <= a[2] + gap && a[1] <= b[3] + gap && b[1] <= a[3] + gap) {
            out[i] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
            out.splice(j, 1);
            merged = true;
          }
        }
      }
    }
    return out;
  }

  // Drop logos and watermarks (the same spot on many pages), and add a whole-page
  // entry where a "Figure N" caption has no picture (a chart drawn as shapes).
  function tidy(found, sentences, lines) {
    const seen = new Map();
    const key = f => f.rect.map(Math.round).join(",");
    found.forEach(f => seen.set(key(f), (seen.get(key(f)) || 0) + 1));
    const figures = found.filter(f => seen.get(key(f)) <= 4);
    const pages = new Set(figures.map(f => f.page));
    sentences.forEach(s => {
      if (s.type === "caption" && CAPTION_RE.test(s.text) && !pages.has(s.page)) {
        pages.add(s.page);
        figures.push({ page: s.page, rect: null });
      }
    });
    figures.sort((a, b) => a.page - b.page || (b.rect ? b.rect[3] : 0) - (a.rect ? a.rect[3] : 0));
    // Running headers repeat from page to page and aren't part of the text, so a
    // picture directly under one belongs at the top of its page.
    const shape = l => l.text.replace(/\d+/g, "#");
    const repeats = new Map();
    lines.forEach(l => repeats.set(shape(l), (repeats.get(shape(l)) || new Set()).add(l.page)));
    const content = lines.filter(l => repeats.get(shape(l)).size < 3 || CAPTION_RE.test(l.text));
    figures.forEach(f => { f.after = textAbove(f, content); });
    return figures;
  }

  // The end of the line of text just above a picture (same column when the page
  // has two), which is where the picture belongs in the reading flow.
  function textAbove(figure, lines) {
    const onPage = lines.filter(l => l.page === figure.page);
    let line;
    if (!figure.rect) line = onPage.find(l => CAPTION_RE.test(l.text));
    else {
      const [x0, , x1, y1] = figure.rect;
      const above = onPage.filter(l => l.y >= y1 - 2);
      const column = above.filter(l => l.x >= x0 - 40 && l.x <= x1);
      line = (column.length ? column : above).sort((a, b) => a.y - b.y)[0];
    }
    return line ? line.text.slice(-30) : null; // null: top of the page
  }

  // ---------- Rendering ----------
  let open = { id: null, pdf: null };
  let observer = null;
  let queue = Promise.resolve();
  let urls = [];

  async function getPdf(docId) {
    if (open.id === docId) return open.pdf;
    const blob = await dbGetFile(docId);
    if (!blob) return null;
    const pdf = await pdfjsLib.getDocument({ data: await blob.arrayBuffer() }).promise;
    open = { id: docId, pdf };
    return pdf;
  }

  // Renders a region of a page (or the whole page) and returns an image URL.
  // One render at a time, so a figure-heavy book doesn't exhaust memory.
  function render(docId, pageNum, rect, cssWidth) {
    const job = queue.then(async () => {
      const pdf = await getPdf(docId);
      if (!pdf) return null;
      const page = await pdf.getPage(pageNum);
      const region = rect || page.view;
      const width = region[2] - region[0];
      const scale = Math.min(3, Math.max(1, (cssWidth * (window.devicePixelRatio || 1)) / width));
      const viewport = page.getViewport({ scale });
      const [ax, ay, bx, by] = viewport.convertToViewportRectangle(region);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(Math.abs(bx - ax)));
      canvas.height = Math.max(1, Math.round(Math.abs(by - ay)));
      await page.render({
        canvasContext: canvas.getContext("2d"),
        viewport,
        transform: [1, 0, 0, 1, -Math.min(ax, bx), -Math.min(ay, by)],
        intent: "print", // keeps rendering when the window is in the background
      }).promise;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      canvas.width = canvas.height = 0;
      const url = URL.createObjectURL(blob);
      urls.push(url);
      return url;
    });
    queue = job.catch(() => {});
    return job;
  }

  function release() {
    if (observer) observer.disconnect();
    observer = null;
    urls.forEach(URL.revokeObjectURL);
    urls = [];
    if (open.pdf) open.pdf.destroy();
    open = { id: null, pdf: null };
  }

  return { CAPTION_RE, findOnPage, tidy, render, release, setObserver: o => { observer = o; } };
})();
