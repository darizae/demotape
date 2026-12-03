// Offline narration and script-based captions. No speech recognition is needed for a known script.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export function synthesizeLocal(bin, backend, voice, text, dir, index) {
  const script = join(dir, "line-" + index + ".txt");
  writeFileSync(script, text, { flag: "wx", mode: 0o600 });
  if (backend === "macos") {
    const audio = join(dir, "line-" + index + ".aiff");
    const args = ["-o", audio, "-f", script];
    if (voice) args.unshift("-v", voice);
    execFileSync("/usr/bin/say", args, { stdio: "pipe" });
    return audio;
  }
  if (backend !== "local") throw new Error("Unsupported local speech backend");
  const base = new URL(process.env.DEMOTAPE_TTS_BASEURL || "http://127.0.0.1:8880/v1");
  if (base.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(base.hostname) ||
      base.username || base.password || base.search || base.hash)
    throw new Error("Local speech requires a literal loopback HTTP endpoint");
  const audio = join(dir, "line-" + index + ".mp3");
  const args = ["--tts", script, audio, voice || process.env.DEMOTAPE_TTS_VOICE || "af_bella"];
  execFileSync(bin, args, { stdio: "pipe", env: { ...process.env,
    DEMOTAPE_TTS_PROVIDER: "OpenAI-compatible", DEMOTAPE_TTS_BASEURL: base.href.replace(/\/$/, ""),
    DEMOTAPE_TTS_MODEL: process.env.DEMOTAPE_TTS_MODEL || "kokoro",
    DEMOTAPE_TTS_KEY: "", DEMOTAPE_ELEVEN_KEY: "" } });
  return audio;
}

function time(ms) {
  ms = Math.round(ms);
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60,
    s = Math.floor(ms / 1000) % 60;
  return [h, m, s].map(n => String(n).padStart(2, "0")).join(":") + "," + String(ms % 1000).padStart(3, "0");
}

export function scriptSrt(clips) {
  let index = 1, previousEnd = 0;
  const cues = [];
  for (const clip of clips) {
    if (!Number.isFinite(clip.at) || clip.at < 0 || !Number.isFinite(clip.duration) || clip.duration <= 0)
      throw new Error("Missing narration timing");
    const words = clip.say.trim().split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    // Keep phrases short; timing within each generated audio clip is approximate.
    const groups = [];
    let line = [];
    const target = Math.ceil(words.length / Math.ceil(words.length / 8));
    for (const word of words) {
      if (line.length && (line.length >= target || [...line, word].join(" ").length > 76)) {
        groups.push(line); line = [];
      }
      line.push(word);
    }
    if (line.length) groups.push(line);
    const start = Math.round(clip.at * 1000), end = Math.round((clip.at + clip.duration) * 1000);
    if (start < previousEnd || end <= start) throw new Error("Overlapping or invalid narration timing");
    let consumed = 0;
    for (const group of groups) {
      const a = start + (end - start) * consumed / words.length;
      consumed += group.length;
      const b = start + (end - start) * consumed / words.length;
      if (Math.round(b) <= Math.round(a)) throw new Error("Caption too short");
      cues.push(index++ + "\n" + time(a) + " --> " + time(b) + "\n" + group.join(" "));
    }
    previousEnd = end;
  }
  if (!cues.length) throw new Error("No caption cues");
  return cues.join("\n\n") + "\n";
}
