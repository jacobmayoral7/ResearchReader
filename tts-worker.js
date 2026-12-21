// Natural-voice engine. Runs the open-source Kokoro-82M text-to-speech model
// (Apache-2.0, via the kokoro-js library) entirely on this device, in a worker so
// the page never freezes while audio is being generated. The model (~90 MB) is
// downloaded once from Hugging Face and then cached by the browser.
import { KokoroTTS } from "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm";

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
let tts = null;
let loading = null;

function post(message, transfer) {
  self.postMessage(message, transfer || []);
}

async function load(device = "wasm", dtype = "q8") {
  if (tts) return tts;
  if (!loading) {
    loading = KokoroTTS.from_pretrained(MODEL_ID, {
      dtype,
      device,
      progress_callback: (p) => {
        if (p && p.status === "progress") post({ type: "progress", file: p.file, loaded: p.loaded, total: p.total });
      },
    }).then((model) => { tts = model; return model; });
  }
  return loading;
}

// Kokoro handles roughly 500 tokens per call; split very long sentences at commas
// and semicolons so nothing gets cut off.
function chunkText(text, max = 280) {
  if (text.length <= max) return [text];
  const parts = text.split(/(?<=[,;:])\s+/);
  const chunks = [];
  let cur = "";
  for (const part of parts) {
    if (cur && (cur + " " + part).length > max) { chunks.push(cur); cur = part; }
    else cur = cur ? cur + " " + part : part;
  }
  if (cur) chunks.push(cur);
  // A chunk can still be too long (no punctuation at all): cut on spaces.
  return chunks.flatMap((c) => {
    if (c.length <= max * 1.6) return [c];
    const words = c.split(" ");
    const out = [];
    let line = "";
    for (const w of words) {
      if (line && (line + " " + w).length > max) { out.push(line); line = w; }
      else line = line ? line + " " + w : w;
    }
    if (line) out.push(line);
    return out;
  });
}

self.onmessage = async (event) => {
  const msg = event.data;
  try {
    if (msg.type === "init") {
      await load(msg.device, msg.dtype);
      post({ type: "ready" });
    } else if (msg.type === "generate") {
      await load();
      const pieces = [];
      let sampleRate = 24000;
      for (const chunk of chunkText(msg.text)) {
        const out = await tts.generate(chunk, { voice: msg.voice, speed: msg.speed });
        pieces.push(out.audio);
        sampleRate = out.sampling_rate;
      }
      const total = pieces.reduce((n, a) => n + a.length, 0);
      const audio = new Float32Array(total);
      let offset = 0;
      for (const a of pieces) { audio.set(a, offset); offset += a.length; }
      post({ type: "audio", id: msg.id, audio, sampleRate }, [audio.buffer]);
    }
  } catch (err) {
    post({ type: "error", id: msg.id, message: String((err && err.message) || err) });
  }
};
