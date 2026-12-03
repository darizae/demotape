// Provider-independent, offline handoff between a recording and its human/agent reviewer.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, writeFile, mkdir, rename, lstat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export async function sha256(file) {
  const stat = await lstat(file);
  if (!stat.isFile()) throw new Error("Expected a regular file: " + file);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
function safeName(name) {
  if (typeof name !== "string" || !name || name === "." || name === ".." ||
      basename(name) !== name || /[\\/\x00]/.test(name)) throw new Error("Unsafe artifact name");
  return name;
}
export async function prepareReview(bin, video, scenes) {
  if (!scenes.length) throw new Error("No scenes to review");
  const dir = dirname(video), frames = join(dir, "review-frames");
  await mkdir(frames, { mode: 0o700 });
  const result = [];
  for (const [index, scene] of scenes.entries()) {
    if (!Number.isFinite(scene.at) || scene.at < 0 || typeof scene.say !== "string")
      throw new Error("Invalid scene");
    const file = "scene-" + String(index + 1).padStart(3, "0") + ".png";
    const path = join(frames, file);
    execFileSync(bin, ["--frame", video, String(scene.at), path, "800"], { stdio: "pipe" });
    result.push({ index, at: scene.at, say: scene.say, file, sha256: await sha256(path) });
  }
  const manifest = { version: 1, video: basename(video), videoSha256: await sha256(video), scenes: result };
  const path = join(dir, "review-request.json");
  await writeFile(path, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return { path, sha256: await sha256(path) };
}

export function evaluateReview(request, response) {
  if (request.version !== 1 || !Array.isArray(request.scenes) || !request.scenes.length)
    throw new Error("Invalid review request");
  if (!Array.isArray(response.scenes) || response.scenes.length !== request.scenes.length)
    throw new Error("Exactly one verdict per scene is required");
  const scenes = request.scenes.map((scene, i) => {
    const verdict = response.scenes[i];
    if (scene.index !== i || verdict.index !== i || verdict.sha256 !== scene.sha256 ||
        !["pass", "fail", "inconclusive"].includes(verdict.verdict) ||
        typeof verdict.reason !== "string" || !verdict.reason.trim())
      throw new Error("Invalid or mismatched verdict for scene " + i);
    return { at: scene.at, say: scene.say, index: i, verdict: verdict.verdict, reason: verdict.reason };
  });
  const outcome = scenes.some(s => s.verdict === "fail") ? "unverified" :
    scenes.some(s => s.verdict === "inconclusive") ? "inconclusive" : "verified";
  return { outcome, pass: outcome === "verified", scenes };
}

export async function finalizeReview(dir, verdictPath) {
  dir = resolve(dir);
  const reportPath = join(dir, "demo-report.json"), requestPath = join(dir, "review-request.json");
  const report = JSON.parse(await readFile(reportPath, "utf8"));
  if (report.verificationMode !== "external" || report.outcome !== "pending_review" || report.assertionsOk !== true)
    throw new Error("No pending external review with passing assertions");
  const requestHash = await sha256(requestPath);
  if (report.reviewRequestSha256 !== requestHash) throw new Error("Review request changed");
  const request = JSON.parse(await readFile(requestPath, "utf8"));
  if (resolve(report.video) !== join(dir, safeName(request.video)) ||
      await sha256(join(dir, request.video)) !== request.videoSha256)
    throw new Error("Video changed");
  for (const scene of request.scenes) {
    if (await sha256(join(dir, "review-frames", safeName(scene.file))) !== scene.sha256)
      throw new Error("Review frame changed: " + scene.index);
  }
  const response = JSON.parse(await readFile(verdictPath, "utf8"));
  if (response.requestSha256 !== requestHash) throw new Error("Verdicts refer to a different request");
  const verdict = evaluateReview(request, response);
  const final = { ...report, ok: verdict.pass, verifyOk: verdict.pass ? true :
    verdict.outcome === "unverified" ? false : null, verify: { pass: verdict.pass, scenes: verdict.scenes },
    outcome: verdict.outcome, verifyUnavailable: verdict.outcome === "inconclusive" ? "External reviewer inconclusive" : null };
  const temp = reportPath + ".finalizing";
  await writeFile(temp, JSON.stringify(final, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  await rename(temp, reportPath);
  return final;
}

// Bounded fallback for clients that expose structured text but drop MCP image blocks.
export async function reviewImageChunk(dir, index, offset) {
  dir = resolve(dir);
  if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(offset) || offset < 0 || offset % 12288)
    throw new Error("Invalid index or byte offset");
  const report = JSON.parse(await readFile(join(dir, "demo-report.json"), "utf8"));
  const requestPath = join(dir, "review-request.json");
  if (report.verificationMode !== "external" || report.reviewRequestSha256 !== await sha256(requestPath))
    throw new Error("Invalid review request");
  const request = JSON.parse(await readFile(requestPath, "utf8"));
  const scene = request.scenes[index];
  if (!scene || scene.index !== index) throw new Error("No such review scene");
  const path = join(dir, "review-frames", safeName(scene.file));
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > 5 * 1024 * 1024) throw new Error("Not a supported review image");
  const bytes = await readFile(path);
  if (createHash("sha256").update(bytes).digest("hex") !== scene.sha256 ||
      !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])))
    throw new Error("Review frame changed or not PNG");
  if (offset >= bytes.length) throw new Error("Offset outside image");
  return { mimeType: "image/png", sha256: scene.sha256, total: bytes.length, offset,
    next: Math.min(offset + 12288, bytes.length), data: bytes.subarray(offset, offset + 12288).toString("base64") };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length === 6 && process.argv[2] === "image-chunk") {
      console.log(JSON.stringify(await reviewImageChunk(process.argv[3], Number(process.argv[4]), Number(process.argv[5]))));
    } else {
      if (process.argv.length !== 5 || process.argv[2] !== "finalize")
        throw new Error("Usage: node external-review.mjs finalize <recording-dir> <verdicts.json> | image-chunk <recording-dir> <scene-index> <byte-offset>");
      const result = await finalizeReview(process.argv[3], process.argv[4]);
      console.log(JSON.stringify({ outcome: result.outcome, video: result.video }));
      process.exitCode = result.outcome === "verified" ? 0 : result.outcome === "unverified" ? 2 : 3;
    }
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
