// Natural voices: drives tts-worker.js (the Kokoro model, running on this computer's
// graphics chip), prepares upcoming sentences ahead of time so playback has no gaps,
// and plays them through an ordinary <audio> element — which also means media keys
// work and Chrome's shared speech queue is never involved.
window.NaturalVoices = (() => {
  const VOICES = [
    { id: "af_heart", name: "Heart", desc: "warm, American" },
    { id: "af_bella", name: "Bella", desc: "bright, American" },
    { id: "bf_emma", name: "Emma", desc: "calm, British" },
    { id: "am_michael", name: "Michael", desc: "steady, American" },
    { id: "am_fenrir", name: "Fenrir", desc: "deep, American" },
    { id: "bm_george", name: "George", desc: "measured, British" },
  ];
  const READY_KEY = "ra-natural-ready";
  const CACHE_LIMIT = 16;
  // The model is too large and too slow for phones and tablets.
  const mobile = /Android|iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  const audio = new Audio();
  let worker = null;
  let ready = null;
  let loading = false; // still downloading or starting up
  let progressListener = null;
  let jobs = [];
  let busy = null;
  let seq = 0;
  let playToken = 0;
  let endTimer = null;
  let wordTimer = null;
  const cache = new Map(); // key -> { promise, url }

  async function supported() {
    if (mobile || !navigator.gpu) return false;
    try { return !!(await navigator.gpu.requestAdapter()); } catch { return false; }
  }

  function downloaded() {
    try { return localStorage.getItem(READY_KEY) === "1"; } catch { return false; }
  }

  function load(onProgress) {
    if (onProgress) progressListener = onProgress;
    if (ready) return ready;
    loading = true;
    ready = new Promise((resolve, reject) => {
      const files = {};
      const fail = (err) => {
        if (worker) worker.terminate();
        worker = null;
        ready = null;
        loading = false;
        const waiting = busy ? [busy, ...jobs] : jobs;
        busy = null;
        jobs = [];
        waiting.forEach((job) => { cache.delete(job.key); job.reject(err); });
        reject(err);
      };
      worker = new Worker("tts-worker.js", { type: "module" });
      worker.onmessage = ({ data }) => {
        if (data.type === "progress") {
          if (!data.total) return;
          files[data.file] = data;
          const sum = Object.values(files).reduce((a, f) => ({ loaded: a.loaded + f.loaded, total: a.total + f.total }), { loaded: 0, total: 0 });
          if (progressListener) progressListener(sum.loaded, sum.total);
        } else if (data.type === "ready") {
          loading = false;
          try { localStorage.setItem(READY_KEY, "1"); } catch { /* private window */ }
          resolve();
        } else if (busy && data.id === busy.id) {
          finishJob(data);
        } else if (data.type === "error") {
          fail(new Error(data.message));
        }
      };
      worker.onerror = (e) => fail(new Error(e.message || "The voice engine couldn't load"));
      worker.postMessage({ type: "init", device: "webgpu", dtype: "fp32" });
    });
    return ready;
  }

  function toWavUrl(samples, rate) {
    const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
    const tag = (at, text) => { for (let k = 0; k < text.length; k++) view.setUint8(at + k, text.charCodeAt(k)); };
    tag(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); tag(8, "WAVE"); tag(12, "fmt ");
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    tag(36, "data"); view.setUint32(40, samples.length * 2, true);
    for (let k = 0; k < samples.length; k++) {
      view.setInt16(44 + k * 2, Math.max(-1, Math.min(1, samples[k])) * 0x7fff, true);
    }
    return URL.createObjectURL(new Blob([view.buffer], { type: "audio/wav" }));
  }

  function pump() {
    if (busy || !jobs.length || !worker) return;
    busy = jobs.shift();
    worker.postMessage({ type: "generate", id: busy.id, text: busy.text, voice: busy.voice, speed: busy.speed });
  }

  function finishJob(data) {
    const job = busy;
    busy = null;
    if (data.type === "audio") {
      const url = toWavUrl(data.audio, data.sampleRate);
      const entry = cache.get(job.key);
      if (entry) entry.url = url;
      job.resolve(url);
      // Forget the oldest clips so a long book doesn't pile up in memory.
      for (const [key, old] of cache) {
        if (cache.size <= CACHE_LIMIT) break;
        if (!old.url || audio.src === old.url) continue;
        URL.revokeObjectURL(old.url);
        cache.delete(key);
      }
    } else {
      cache.delete(job.key);
      job.reject(new Error(data.message));
    }
    pump();
  }

  // The model itself speaks up to 1.6x; anything faster is time-stretched on top.
  const modelSpeed = (rate) => Math.round(Math.min(1.6, Math.max(0.5, rate)) * 10) / 10;

  function synth(text, voice, rate, urgent) {
    const speed = modelSpeed(rate);
    const key = `${voice}|${speed}|${text}`;
    const hit = cache.get(key);
    if (hit) {
      const queued = jobs.findIndex((job) => job.key === key);
      if (urgent && queued > 0) jobs.unshift(...jobs.splice(queued, 1));
      return hit.promise;
    }
    let job;
    const promise = new Promise((resolve, reject) => {
      job = { id: `j${++seq}`, key, text, voice, speed, resolve, reject };
    });
    cache.set(key, { promise, url: null });
    if (urgent) jobs.unshift(job); else jobs.push(job);
    load().then(pump, () => {});
    return promise;
  }

  function stop() {
    playToken++;
    clearTimeout(endTimer);
    clearInterval(wordTimer);
    audio.onended = null;
    audio.pause();
    // Drop work that hasn't started; whoever jumped elsewhere doesn't need it.
    jobs.forEach((job) => cache.delete(job.key));
    jobs = [];
  }

  // Shuts the voice engine down, giving back the graphics memory it holds.
  function unload() {
    stop();
    if (loading) return; // a download in progress is left to finish
    if (worker) worker.terminate();
    worker = null;
    ready = null;
    busy = null;
    cache.forEach((entry) => { if (entry.url) URL.revokeObjectURL(entry.url); });
    cache.clear();
    audio.removeAttribute("src");
  }

  function speak({ text, voice, rate, pause }, { onstart, onprogress, onend, onerror }) {
    const token = ++playToken;
    clearTimeout(endTimer);
    clearInterval(wordTimer);
    synth(text, voice, rate, true).then((url) => {
      if (token !== playToken) return;
      audio.src = url;
      audio.defaultPlaybackRate = audio.playbackRate = rate / modelSpeed(rate);
      audio.onended = () => {
        clearInterval(wordTimer);
        endTimer = setTimeout(() => { if (token === playToken) onend(); }, pause);
      };
      return audio.play().then(() => {
        if (token !== playToken) return;
        onstart();
        wordTimer = setInterval(() => {
          if (audio.duration) onprogress(audio.currentTime / audio.duration);
        }, 80);
      });
    }).catch((err) => {
      if (token === playToken) onerror(err);
    });
  }

  function prefetch(texts, voice, rate) {
    texts.forEach((text) => synth(text, voice, rate, false).catch(() => {}));
  }

  return { VOICES, supported, downloaded, load, speak, prefetch, stop, unload };
})();
