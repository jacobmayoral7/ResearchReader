# Read Aloud — Research Reader

A tiny personal website for reading PDFs (papers, book chapters, class readings) out loud.

- Upload a PDF — it's parsed entirely in your browser (nothing is sent to a server).
- Text is read aloud using your browser/OS's built-in text-to-speech voices.
- Adjustable speed, pitch, and voice — voices are auto-sorted so natural-sounding
  ones (Enhanced/Premium/Neural/network voices) are suggested first.
- Detects headings (Abstract, Introduction, Methods, ...) from the PDF's font sizes
  and announces them ("Heading: Methods") when read aloud.
- Optional toggle to skip the title/author block and boilerplate (running headers/
  footers, copyright lines, DOIs, journal/volume info) — on by default.
- **Skips citations** such as "(35, 14)", "[12]" or "(Smith et al., 2020)" while keeping
  parentheses that matter, such as "(r = .45)" or "(8-12)". On by default. A second
  toggle skips everything in parentheses.
- **Reads straight through page turns**: a sentence split by a page number, running
  header or figure is joined back together.
- Click any sentence to jump there; current sentence is highlighted and auto-scrolled.
- Your documents and reading position are saved in the browser (IndexedDB), so you can
  close the tab and pick up where you left off.
- Light/dark theme and adjustable text size.
- **Pictures and figures** from PDFs and web pages are shown in the text (never
  read aloud). Click one to enlarge it, or use **Show page** to see the original
  page, which covers tables and charts that aren't stored as pictures. The PDF is
  kept in your browser for this. Documents added earlier offer **Add the PDF
  again**, which keeps your place and notes.
- **Figure descriptions (optional, AI)**: under any figure, **Describe this figure**
  has Claude say what it shows, and the description is read when listening reaches
  it. Settings can describe a whole chapter's figures at once. This uses your own
  [Anthropic API key](https://platform.claude.com/settings/keys) (about 1 to 2 cents
  a figure), stored only in your browser. The figure, its caption and nearby text are
  sent to Anthropic only when you ask.
- **Notes**: press the bookmark button (or `N`, or double-click a sentence) to mark
  what matters, with or without a comment. **Notes** lists them all, jumps back to
  each one, and copies or saves them as a text file. Notes stay on the device
  where you wrote them.
- Besides the file picker, you can paste a direct link to a PDF **or a regular
  webpage** and it'll fetch and read it (works in any browser, including
  Safari). For a webpage, it extracts the main article text using the same
  reader-mode heuristic as the Chrome extension (`<article>`/`<main>`, with
  nav/header/footer/sidebar clutter stripped). This only works if the source
  site allows cross-site fetching (CORS) — and in practice **most websites
  don't**, even ones that are otherwise fully public (Wikipedia and arXiv's own
  abstract pages both block it, for example) — CORS is normally only enabled
  for APIs meant to be consumed by other sites, not for regular browsable
  pages. It also can't see content a page builds with client-side JavaScript
  after load (React/Vue-style apps), since only the initial HTML is fetched.
  When a link doesn't work, downloading/saving the page and using Upload PDF
  (or copy-pasting the text) is the reliable fallback.
- Detects **chapters**: it uses the PDF's own bookmarks (table of contents) when it
  has them, falling back to "Chapter N"-style headings, and finally to plain section
  headings. A chapter bar in the reader lets you jump to any chapter or step
  previous/next, and an optional **One chapter at a time** mode stops playback at
  the end of each chapter (parked at the start of the next, ready to resume).
- Skips **figure/table captions and the text inside charts** (axis labels, tick
  numbers) along with the title/author block and boilerplate — same toggle,
  on by default. Body text that merely *mentions* a figure ("Figure 3 shows…") is
  still read; only real captions ("Figure 3. …") are skipped. Documents uploaded
  before this was added need to be re-uploaded to get chapter detection and caption
  skipping.
- On a computer you can **drag and drop** one or more PDFs onto the library screen.
  A single file opens right away; several are all added at once (into the open
  folder, if you're inside one).
- Documents can be grouped into folders (e.g. one per class) — each doc card has
  a "move to folder" dropdown, and folders show up as pill-shaped cards at the
  top of the library. Uploading or pasting a link while a folder is open drops
  the new document straight into that folder. Deleting a folder only ungroups
  its documents; it never deletes them.

- Works on **books with one font size throughout** (text-only reflows, OCR'd
  textbooks) where headings can't be found by size: it finds "Chapter N" openers and
  short title-case section headings from the layout instead, skips the front matter
  (cover, contents, preface) before Chapter 1, and treats end-of-chapter **Key Terms,
  Study Questions and answer keys** as skippable boilerplate. Tested on a 525-page,
  22-chapter textbook. Re-upload older documents to get this.
- **Skips reference lists**, including a chapter's "Recommended Readings" and the
  "References" section at the back, and doesn't read web links or DOIs aloud: one
  toggle, on by default. Documents saved earlier pick up this, citation skipping,
  joined sentences and the chapter list when next opened.
- **Word-by-word highlighting** of what's being spoken (where the voice reports word
  positions; Chrome's online "Google" voices don't).
- **Skip ±15 seconds** (↺ 15 / 15 ↻, or Shift+←/→), estimated from your speed setting.
- **Sleep timer**: 5 minutes to 1 hour, or "End of chapter".
- **Pronunciations & skipped words**: teach it to say "ATP" as "A T P", or leave the
  replacement empty to never read a word. Saved on this device.
- **Headphone / media-key controls** on desktop (play, pause, next, previous, ±15 s).
  On iPhone, built-in voices stop when the screen locks; use a Read Aloud voice for
  listening with the screen off.

## Read Aloud voices (default on phones)

Ten small voices that make real audio on your device, using
[mesm-tts](https://huggingface.co/mesmertech/mesm-tts) (Apache-2.0, copied into
`voices/` with its license). Each voice downloads once (2 to 7 MB). Because they play
like music, they are meant to keep going with Silent Mode on or the screen locked.
Your documents are not sent anywhere. A pronunciation helper for unusual words is
loaded from jsDelivr.

## Natural voices (computers only, optional)

The app reads with your device's own voices by default, which cost almost no
computing power. The voice menu also offers six natural voices from
[Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (Apache-2.0), run in the
browser through [kokoro-js](https://www.npmjs.com/package/kokoro-js). They need a
one-time download of about 330 MB and a browser with WebGPU (current Chrome or
Edge). **They are heavy:** on an M2 MacBook Air with 16 GB they held the graphics
chip near full load and froze the mouse, so pick them only on a powerful
computer. For a better voice without that cost on a Mac, download an Enhanced or
Premium voice (System Settings, Accessibility, Spoken Content, System Voice,
Manage Voices). Speech is generated on your computer; your documents are never sent anywhere.
The next two sentences are prepared ahead, so there is no gap between sentences.
Phones and tablets don't offer these, because the model is too heavy for them. Word highlighting with these voices is paced by word length, so it is
approximate, and the pitch control applies to device voices only.

Reading options (what to skip, one chapter at a time, sleep timer, pitch,
pronunciations) are behind the settings button next to the voice menu.

## Running it locally

No build step needed — it's plain HTML/CSS/JS. Just serve the folder, e.g.:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000 in your browser. (Opening `index.html` directly via
`file://` also mostly works, but some browsers restrict IndexedDB/worker loading over
`file://`, so a local server is more reliable.)

## Deploying to GitHub Pages

1. Push this folder to a GitHub repository.
2. In the repo, go to **Settings → Pages**.
3. Under "Build and deployment", set **Source** to "Deploy from a branch", pick your
   default branch and the `/ (root)` folder, then save.
4. GitHub will publish it at `https://<your-username>.github.io/<repo-name>/`.

## Installing it on your phone

This is a Progressive Web App (PWA), so it can be installed as a home-screen app
without an App Store:

- **iPhone/iPad (Safari)**: open the site, tap the Share icon, then **Add to Home
  Screen**.
- **Android (Chrome)**: open the site, tap the ⋮ menu, then **Install app** (or
  **Add to Home screen**).

Once installed, it opens full-screen like a regular app and works offline — your
uploaded PDFs, reading position, and settings are all stored on-device, and the app
shell (plus the PDF-parsing library) is cached so you can even upload a new PDF
without a connection.

## Chrome extension

`chrome-extension/` is a small Manifest V3 extension that adds a toolbar popup with:

- **Read selected text**, **Read this page aloud**, and **Pick paragraphs to
  read** all read *right there on the page* — a floating player is injected
  directly into the tab you're on, so you can keep following along on the
  actual page instead of being sent anywhere else. "Read selected text" only
  appears (in the popup, and as a right-click option) when you've actually
  selected some text; otherwise it stays out of the way.
- The floating player has the same controls as the main app: play/pause, stop,
  speed, pitch, a voice picker (sorted so natural-sounding Enhanced/Premium/
  Neural/network voices come first), and a "skip citations & (parentheses)"
  toggle. These preferences are saved in the extension's own storage — not the
  page's — so they carry over between different sites instead of resetting on
  every domain.
- **Pick paragraphs to read** turns on a picking mode: hover highlights
  clickable paragraphs, clicking one adds it to a numbered reading queue (click
  again to remove it), and the queue reads back in the order you clicked —
  paragraphs don't have to be in the page's original order. Hit the floating
  **Play** button once you've picked what you want.
- Whole-page extraction uses a lightweight reader-mode heuristic
  (`<article>`/`<main>`, with nav/header/footer/sidebar/TOC clutter and
  figures/images with their captions stripped,
  falling back to the largest text block on the page) — it works well on most
  articles but isn't a full Readability parser, so it can occasionally pick up
  a stray banner or miss on unusual layouts. The paragraph picker uses the same
  clutter filtering to keep menu/TOC items out of its candidate list.
- **Send PDF to app** — fetches the current tab's PDF and sends it into the main
  Read Aloud app (so it gets the full treatment: heading detection, library,
  resume position). You can also right-click a PDF link (or right-click on an
  open PDF) for the same option in the context menu.

To install it (unpacked extensions can't be published without a Chrome Web Store
listing, so this is a one-time manual step):

1. Go to `chrome://extensions`.
2. Turn on **Developer mode** (top-right).
3. Click **Load unpacked** and select the `chrome-extension` folder.

After pulling any update to this repo that touches the `chrome-extension/` folder,
click the reload icon on the extension's card in `chrome://extensions` to pick up
the change.

There's no Safari equivalent here — Apple requires all Safari extensions, even for
purely personal/local use, to be built and signed through Xcode with an Apple ID
(and re-signed every 7 days without a paid Apple Developer account). The
"paste a link" field in the app and drag-and-drop file upload cover the same need
in Safari without that overhead.

## Installing it on your computer

Since this is a PWA, desktop Chrome/Edge and Safari (macOS Sonoma/Safari 17+) can
install it as a real desktop app too, not just on phones:

- **Chrome/Edge**: open the site, click the install icon in the address bar (or
  menu → **Install Read Aloud…**).
- **Safari (macOS)**: open the site, then **File → Add to Dock**.

## Notes / limits

- Chrome has a single speech queue shared by every tab, window and extension. If one
  place is reading (or has reading *paused*), another place's speech can sit behind it
  and never start. So "Pause" here really stops and keeps your place (Play re-reads
  that sentence), and starting playback in the app, a second app window, or the
  extension's player stops the others. If Play still does nothing, the app says so;
  closing other tabs that might be reading, or quitting Chrome fully (Cmd+Q) and
  reopening, clears it.
- If a voice errors out or never starts, the app switches once to a built-in voice
  and tells you (instead of silently doing nothing); if that fails too it stops and
  says so. Chrome's "Google ..." voices stream from Google's servers and are the
  usual culprit, so they're listed under "Other voices" and are never the automatic
  default (they stay selectable). The app files are fetched fresh whenever you're
  online, so updates show on the next open, and the saved copy is only used offline.
- Text-to-speech quality and available voices depend on your browser and OS (Chrome,
  Edge, and Safari all ship different voice sets). For less robotic speech on a Mac,
  install an Enhanced/Premium voice via System Settings → Accessibility → Spoken
  Content → System Voice → Manage Voices, then reload this page and pick it from the
  Voice dropdown.
- Heading detection and the title/author/boilerplate filters are heuristics based on
  font size and common patterns — they work well on typical journal-article PDFs but
  can occasionally misclassify an unusual layout. Turn the toggles off if a document
  seems to be losing content it shouldn't.
- Scanned/image-only PDFs (no selectable text) can't be read aloud — only PDFs with
  real text content work.
- Your saved library lives in each browser's local storage, so it won't sync between
  different browsers or devices automatically.
