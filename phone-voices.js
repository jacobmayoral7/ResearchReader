// The app's own voices. Unlike the browser's built-in speech, they produce real
// audio played by an <audio> element, which is what lets a phone keep playing
// with Silent Mode on or the screen locked.
//
// Sentences are made into audio ahead of time and joined into longer pieces
// (a few seconds first, then minutes), so there is little to do mid-listening.
window.PhoneVoices = (() => {
  const VOICES = [
    { id: "heart", name: "Heart", desc: "warm, American", file: "v2/models/v2g.pdn", gain: 2.4 },
    { id: "wren", name: "Wren", desc: "clear, American", file: "voices/wren.pdn", gain: 1.4 },
    { id: "everly", name: "Everly", desc: "soft, American", file: "voices/everly.pdn", gain: 1.7 },
    { id: "hadley", name: "Hadley", desc: "calm, American", file: "voices/hadley.pdn", gain: 2.2 },
    { id: "miles", name: "Miles", desc: "deep, American man", file: "voices/miles.pdn", gain: 2.8 },
    { id: "trevor", name: "Trevor", desc: "lively, American man", file: "voices/trevor.pdn", gain: 1.2 },
    { id: "bryony", name: "Bryony", desc: "warm, British", file: "voices/bryony.pdn", gain: 0.1 },
    { id: "maeve", name: "Maeve", desc: "bright, British", file: "voices/maeve.pdn", gain: 1.4 },
    { id: "edwin", name: "Edwin", desc: "crisp, British man", file: "voices/edwin.pdn", gain: -1.8 },
    { id: "hugh", name: "Hugh", desc: "gentle, British man", file: "voices/hugh.pdn", gain: -1.8 },
  ];

  const HZ = 24000;
  const CHUNK_SECONDS = [8, 45, 240]; // length of the 1st, 2nd and later pieces
  const AHEAD = 2;                    // pieces kept ready beyond the one playing
  const TAIL = 0.4;                   // silence ending each piece; the next starts inside it

  const audio = new Audio();
  audio.preload = "auto";

  let worker = null;
  let session = null;
  let seq = 0;
  const waiting = new Map(); // request id -> { resolve, reject }

  // Needs the WebAssembly vector instructions (iPhone: iOS 16.4 or newer).
  function supported() {
    try {
      return typeof Worker === "function" && WebAssembly.validate(new Uint8Array(
        [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
    } catch { return false; }
  }

  function startWorker() {
    if (worker) return worker;
    worker = new Worker("voices/worker.mjs", { type: "module" });
    worker.onmessage = ({ data }) => {
      if (data.type === "downloading") { session?.hooks.onDownloading(); return; }
      const request = waiting.get(data.id);
      if (!request) return;
      waiting.delete(data.id);
      if (data.type === "audio") request.resolve(data.pcm);
      else request.reject(new Error(data.message));
    };
    worker.onerror = (e) => {
      e.preventDefault();
      killWorker(new Error("the voice engine could not start"));
    };
    return worker;
  }

  function killWorker(reason) {
    worker?.terminate();
    worker = null;
    waiting.forEach(r => r.reject(reason));
    waiting.clear();
  }

  function say(voice, text) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, { resolve, reject });
      startWorker().postMessage({ id, voice, text });
    });
  }

  function wav(parts, samples) {
    const header = new DataView(new ArrayBuffer(44));
    const tag = (o, str) => { for (let k = 0; k < str.length; k++) header.setUint8(o + k, str.charCodeAt(k)); };
    tag(0, "RIFF"); header.setUint32(4, 36 + samples * 2, true); tag(8, "WAVE"); tag(12, "fmt ");
    header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 1, true);
    header.setUint32(24, HZ, true); header.setUint32(28, HZ * 2, true);
    header.setUint16(32, 2, true); header.setUint16(34, 16, true);
    tag(36, "data"); header.setUint32(40, samples * 2, true);
    return new Blob([header, ...parts], { type: "audio/wav" });
  }

  const silence = URL.createObjectURL(wav([new Int16Array(HZ)], HZ));

  const play = () => audio.play().catch(() => { /* the pause check below reports it */ });
  const release = (chunk) => { if (chunk) URL.revokeObjectURL(chunk.url); };

  // Loop silence while nothing is ready. Started from a tap, this also gives the
  // page permission to play the speech that arrives a moment later.
  function hold() {
    audio.loop = true;
    audio.src = silence;
    play();
  }

  async function build(s) {
    const target = CHUNK_SECONDS[Math.min(s.made, CHUNK_SECONDS.length - 1)] * HZ;
    const parts = [], items = [];
    let length = 0;
    while (length < target) {
      const item = s.source(s.cursor);
      if (item.done) { s.end = item.at; break; }
      s.cursor = item.after;
      const pcm = await say(s.voice, item.text);
      if (session !== s) return null;
      const gap = new Int16Array(Math.round(item.pause * HZ));
      items.push({ index: item.index, start: length / HZ, end: (length + pcm.length) / HZ });
      parts.push(pcm, gap);
      length += pcm.length + gap.length;
    }
    if (!items.length) return null;
    const tail = new Int16Array(Math.round(TAIL * HZ));
    parts.push(tail);
    length += tail.length;
    s.made++;
    return { url: URL.createObjectURL(wav(parts, length)), items, duration: length / HZ };
  }

  async function fill(s) {
    if (s.filling) return;
    s.filling = true;
    try {
      while (session === s && s.end === null && s.ready.length < AHEAD) {
        const chunk = await build(s);
        if (session !== s) { release(chunk); return; }
        if (chunk) s.ready.push(chunk);
        if (!s.chunk && s.ready.length) advance(s);
      }
      s.filling = false;
      if (session === s && !s.chunk) advance(s);
    } catch (err) {
      if (session !== s) return;
      const { hooks } = s;
      stop();
      hooks.onError(err);
    }
  }

  function advance(s) {
    if (session !== s) return;
    const next = s.ready.shift();
    if (next) {
      release(s.chunk);
      s.chunk = next;
      audio.loop = false;
      audio.src = next.url;
      audio.defaultPlaybackRate = audio.playbackRate = s.rate;
      if (!s.paused) play();
      fill(s);
    } else if (s.end !== null && !s.filling) {
      const { hooks, end } = s;
      stop();
      hooks.onDone(end);
    } else if (s.chunk) {
      // Ran out before the next piece was made.
      release(s.chunk);
      s.chunk = null;
      if (!s.paused) hold();
      fill(s);
    }
  }

  function tick() {
    const s = session;
    if (!s || !s.chunk || audio.loop) return;
    const time = audio.currentTime;
    let item = s.chunk.items[0];
    for (const it of s.chunk.items) if (it.start <= time) item = it;
    if (s.said !== item.index) {
      s.said = s.index = item.index;
      s.hooks.onSentence(item.index);
    }
    if (session !== s) return; // the app stopped us (sleep timer)
    s.hooks.onWord(item.index, Math.min(1, Math.max(0, (time - item.start) / (item.end - item.start || 1))));
    if (!s.paused && time >= s.chunk.duration - TAIL && (s.ready.length || (s.end !== null && !s.filling))) advance(s);
  }

  audio.addEventListener("timeupdate", tick); // keeps coming while the screen is locked
  setInterval(tick, 100);                     // smoother word highlighting on screen
  audio.addEventListener("ended", () => { if (session) advance(session); });

  // A phone call or another app can pause or resume us; keep the buttons honest.
  audio.addEventListener("pause", () => {
    const s = session;
    setTimeout(() => {
      if (s && session === s && !s.paused && audio.paused && !audio.ended) {
        s.paused = true;
        s.hooks.onPaused();
      }
    }, 80);
  });
  audio.addEventListener("play", () => {
    if (session?.paused && !audio.paused) {
      session.paused = false;
      session.hooks.onResumed();
    }
  });

  // `source(n)` returns the next thing to read at or after sentence n:
  // { index, text, pause, after } or { done: true, at }.
  function start({ voiceId, from, rate, key, source, hooks }) {
    stop();
    const voice = VOICES.find(v => v.id === voiceId) || VOICES[0];
    const s = session = {
      voice, rate, key, source, hooks,
      cursor: from, index: from, said: null, end: null,
      chunk: null, ready: [], made: 0, filling: false, paused: false,
    };
    hold();
    fill(s);
  }

  function pause() {
    if (!session) return;
    session.paused = true;
    audio.pause();
  }

  function resume() {
    if (!session) return;
    session.paused = false;
    play();
  }

  function canResume(index, key) {
    return !!session && session.paused && !!session.chunk && session.index === index && session.key === key;
  }

  // Jump within audio already made: instant, and works from the lock screen.
  function seekTo(index) {
    const item = session?.chunk?.items.find(it => it.index === index);
    if (!item) return false;
    audio.currentTime = item.start;
    session.index = index;
    return true;
  }

  function setRate(rate) {
    if (!session) return;
    session.rate = rate;
    audio.defaultPlaybackRate = audio.playbackRate = rate;
  }

  function stop() {
    const s = session;
    if (!s) return;
    session = null;
    audio.pause();
    release(s.chunk);
    s.ready.forEach(release);
  }

  // Stop and give the engine's memory back.
  function unload() {
    stop();
    killWorker(new Error("closed"));
  }

  return { VOICES, supported, start, pause, resume, canResume, seekTo, setRate, stop, unload, isActive: () => !!session };
})();
