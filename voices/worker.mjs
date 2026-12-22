// Makes speech audio on this device, off the main thread so the page stays responsive.
// The speech engine in this folder is mesm-tts (Apache-2.0, see LICENSE and NOTICE).
import { edges } from "./pv/flow.mjs";

// Voice weights are fetched once, from one exact version of the project.
const MODELS = "https://huggingface.co/mesmertech/mesm-tts/resolve/40a3b2aa25ac9f1eea64b7ecb1da39891590820e/web/";
const MODEL_CACHE = "ra-voice-models";

let current = null; // { id, ready: Promise<tts> }

async function modelBytes(path) {
  const url = MODELS + path;
  const cache = await caches.open(MODEL_CACHE).catch(() => null);
  let res = cache && await cache.match(url);
  if (!res) {
    postMessage({ type: "downloading" });
    res = await fetch(url);
    if (!res.ok) throw new Error(`the voice download failed (${res.status})`);
    if (cache) await cache.put(url, res.clone()).catch(() => { /* storage full: use it once */ });
  }
  return new Uint8Array(await res.arrayBuffer());
}

async function createVoice(voice) {
  const model = await modelBytes(voice.file);
  // Pronunciation help for words outside the built-in dictionary.
  const espeak = () => import("./espeak.mjs");
  if (voice.id === "heart") {
    const { loadParadee } = await import("./v2/paradee.mjs");
    return loadParadee({ model, espeak });
  }
  const { loadParadee, relaxedSimdSupported } = await import("./pv/pv.mjs");
  const relaxed = relaxedSimdSupported();
  return loadParadee({
    model, espeak, relaxed,
    base: new URL("./v2/", import.meta.url).href,
    wasm: new URL(`./pv/engine/${relaxed ? "pdn_r" : "pdn"}.wasm`, import.meta.url).href,
  });
}

const UNITS = {
  kg: "kilograms", mg: "milligrams", lb: "pounds", lbs: "pounds", km: "kilometers", cm: "centimeters",
  mm: "millimeters", ms: "milliseconds", Hz: "hertz", kHz: "kilohertz", kcal: "kilocalories",
};
const SYMBOLS = {
  "<": " less than ", ">": " greater than ", "=": " equals ", "≤": " at most ", "≥": " at least ",
  "±": " plus or minus ", "≈": " about ", "×": " times ",
};

function readable(text) {
  return text
    .replace(/(\d)\s?(kg|mg|lbs|lb|km|cm|mm|ms|kHz|Hz|kcal)\b/g, (m, n, unit) => `${n} ${UNITS[unit]}`)
    .replace(/[<>=≤≥±≈×]/g, c => SYMBOLS[c])
    .replace(/\s{2,}/g, " ")
    .trim();
}

// If the pronunciation helper can't be loaded (offline the first time), spell the
// unknown words rather than dropping the whole sentence.
async function spellUnknown(tts, text) {
  const out = [];
  for (const word of text.split(/\s+/)) {
    try {
      await tts.phonemize(word);
      out.push(word);
    } catch {
      const letters = word.replace(/[^\p{L}\p{N}]/gu, "").toUpperCase().split("").join(" ");
      out.push(letters + (word.match(/[.,;:!?]+$/)?.[0] || ""));
    }
  }
  return out.join(" ");
}

// Trim the silence at both ends, set the voice's level, and pack as 16-bit audio.
function pack(samples, gainDb) {
  const [start, end] = edges(samples);
  if (start < 0) return new Int16Array(0);
  const from = Math.max(0, start - 480);
  const to = Math.min(samples.length, end + 1200);
  const gain = 10 ** (gainDb / 20);
  const pcm = new Int16Array(to - from);
  for (let i = from; i < to; i++) {
    let y = samples[i] * gain;
    const a = Math.abs(y);
    if (a > 0.9) y = Math.sign(y) * (0.9 + 0.1 * Math.tanh((a - 0.9) / 0.1));
    pcm[i - from] = y * 32767;
  }
  return pcm;
}

async function say(voice, text) {
  if (!current || current.id !== voice.id) current = { id: voice.id, ready: createVoice(voice) };
  let tts;
  try {
    tts = await current.ready;
  } catch (err) {
    current = null; // try again next time
    throw err;
  }
  const clean = readable(text);
  let samples;
  try {
    samples = await tts.synth(clean);
  } catch {
    samples = await tts.synth(await spellUnknown(tts, clean));
  }
  return pack(samples, voice.gain);
}

let queue = Promise.resolve();
onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      const pcm = await say(data.voice, data.text);
      postMessage({ type: "audio", id: data.id, pcm }, [pcm.buffer]);
    } catch (err) {
      postMessage({ type: "error", id: data.id, message: String(err?.message || err) });
    }
  });
};
