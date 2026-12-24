// Pictures and figures. At upload, find where each page draws its images; while
// reading, cut those regions out of the saved PDF and show them in the text. They
// are never read aloud. Any page can also be opened whole, which covers charts and
// tables drawn as vector shapes.
window.Figures = (() => {
  const CAPTION_RE = /^(?:figure|fig\.?)\s*\d+/i;

  // ---------- Finding images ----------
  async function paintedRects(page) {
    const OPS = pdfjsLib.OPS;
    const { fnArray, argsArray } = await page.getOperatorList();
    const paint = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat, OPS.paintJpegXObject].filter(Boolean));
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    const images = [];
    const shapes = [];
    const clipOnly = new Set([OPS.clip, OPS.eoClip, OPS.endPath]);
    const box = corners => {
      const points = corners.map(p => pdfjsLib.Util.applyTransform(p, ctm));
      const xs = points.map(c => c[0]);
      const ys = points.map(c => c[1]);
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    };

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
      // An image fills the unit square under the current transform.
      else if (paint.has(fn)) images.push(box([[0, 0], [1, 0], [0, 1], [1, 1]]));
      else if (fn === OPS.constructPath && args[2] && !clipOnly.has(fnArray[k + 1])) {
        const [minX, maxX, minY, maxY] = args[2];
        shapes.push(box([[minX, minY], [maxX, minY], [minX, maxY], [maxX, maxY]]));
      }
    }
    return { images, shapes };
  }

  const rounded = r => r.map(v => Math.round(v * 10) / 10);

  async function findOnPage(page, pageNum) {
    const { images } = await paintedRects(page);
    const [x0, y0, x1, y1] = page.view;
    const pageArea = (x1 - x0) * (y1 - y0);
    return mergeTouching(images)
      .map(r => [Math.max(r[0], x0), Math.max(r[1], y0), Math.min(r[2], x1), Math.min(r[3], y1)])
      .filter(r => r[2] - r[0] >= 80 && r[3] - r[1] >= 60)
      // A picture covering the whole page is a scan or a background, not a figure.
      .filter(r => (r[2] - r[0]) * (r[3] - r[1]) < pageArea * 0.85)
      .map(r => ({ page: pageNum, rect: rounded(r) }));
  }

  // ---------- Figures findOnPage misses ----------
  // Charts drawn with lines and shapes, and short strips. Only looked for on a
  // page with a real caption; returns nothing rather than the whole page.
  const isCaption = text => CAPTION_RE.test(text) && /^F/.test(text) && !Cleanup.MENTION_RE.test(text);

  const pageLines = async (page, pageNum) => groupItemsIntoLines((await page.getTextContent()).items, pageNum);

  async function findDrawn(page, pageNum) {
    const lines = await pageLines(page, pageNum);
    const captions = lines.filter(l => isCaption(l.text));
    if (!captions.length || captions.length > 3) return null; // none, or a credits list
    const caption = captions[0];

    const { images, shapes } = await paintedRects(page);
    const [x0, y0, x1, y1] = page.view;
    const pageArea = (x1 - x0) * (y1 - y0);
    const parts = images.concat(shapes).filter(r => (r[2] - r[0]) * (r[3] - r[1]) < pageArea * 0.6);
    const within = (r, outer) => r[0] >= outer[0] - 1 && r[1] >= outer[1] - 1 && r[2] <= outer[2] + 1 && r[3] <= outer[3] + 1;
    const gap = r => Math.max(0, r[1] - caption.y, caption.y - r[3]);
    const best = mergeTouching(parts, 12, 1500)
      .filter(r => {
        const width = r[2] - r[0], height = r[3] - r[1];
        if (width < 120 || height < 30 || width * height > pageArea * 0.85) return false;
        return images.some(i => within(i, r)) || (height >= 60 && shapes.filter(s => within(s, r)).length >= 8);
      })
      .sort((a, b) => gap(a) - gap(b))[0];
    if (!best || gap(best) > 250) return null;

    // Take in axis labels and other short bits of text around the drawing.
    let [left, bottom, right, top] = best;
    lines.forEach(l => {
      if (l === caption || l.text.length > 30) return;
      if (l.x < best[0] - 40 || l.x > best[2] + 20 || l.y < best[1] - 22 || l.y > best[3] + 14) return;
      left = Math.min(left, l.x);
      bottom = Math.min(bottom, l.y - 3);
      top = Math.max(top, l.y + l.fontSize);
    });
    const rect = [Math.max(x0, left - 6), Math.max(y0, bottom - 4), Math.min(x1, right + 6), Math.min(y1, top + 4)];
    const figure = { page: pageNum, rect: rounded(rect) };
    figure.after = textAbove(figure, lines);
    return figure;
  }

  async function addDrawn(pdf, figures, sentences) {
    const kept = figures.filter(f => f.rect || f.url); // drops old whole-page stand-ins
    const have = new Set(kept.map(f => f.page));
    const captioned = new Set(sentences.filter(s => s.type === "caption" && isCaption(s.text)).map(s => s.page));
    // Cropped figures that were saved without their place on the page.
    for (const figure of kept.filter(f => f.rect && f.after === null && captioned.has(f.page))) {
      figure.after = textAbove(figure, await pageLines(await pdf.getPage(figure.page), figure.page));
    }
    for (const n of [...captioned].filter(n => !have.has(n))) {
      try {
        const drawn = await findDrawn(await pdf.getPage(n), n);
        if (drawn) kept.push(drawn);
      } catch (err) { console.warn("Couldn't look for a figure:", err); }
    }
    return kept.sort((a, b) => a.page - b.page || (b.rect ? b.rect[3] : 0) - (a.rect ? a.rect[3] : 0));
  }

  // Some PDFs slice one picture into strips; join rectangles that touch.
  function mergeTouching(rects, gap = 4, limit = 400) {
    const out = rects.map(r => r.slice()).slice(0, limit);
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

  // Drop logos and watermarks (the same spot on many pages).
  function tidy(found, lines) {
    const seen = new Map();
    const key = f => f.rect.map(Math.round).join(",");
    found.forEach(f => seen.set(key(f), (seen.get(key(f)) || 0) + 1));
    const figures = found.filter(f => seen.get(key(f)) <= 4);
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
    const [x0, , x1, y1] = figure.rect;
    const above = onPage.filter(l => l.y >= y1 - 2);
    const column = above.filter(l => l.x >= x0 - 40 && l.x <= x1);
    const line = (column.length ? column : above).sort((a, b) => a.y - b.y)[0];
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

  return { CAPTION_RE, findOnPage, tidy, addDrawn, render, release, setObserver: o => { observer = o; } };
})();
