import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { evaluateReview, finalizeReview, sha256 } from "./external-review.mjs";
import { scriptSrt, synthesizeLocal } from "./local-speech.mjs";

const sample = { version: 1, scenes: [
  { index: 0, at: 1, say: "First", sha256: "a" },
  { index: 1, at: 3, say: "Second", sha256: "b" }
] };
const response = { scenes: [
  { index: 0, sha256: "a", verdict: "pass", reason: "visible" },
  { index: 1, sha256: "b", verdict: "pass", reason: "visible" }
] };
test("strict complete ordered verdicts", () => {
  assert.equal(evaluateReview(sample, response).outcome, "verified");
  assert.throws(() => evaluateReview(sample, { scenes: response.scenes.slice(0, 1) }));
  assert.throws(() => evaluateReview(sample, { scenes: [...response.scenes].reverse() }));
  assert.throws(() => evaluateReview(sample, { scenes: [{ ...response.scenes[0], verdict: "not pass" }, response.scenes[1]] }));
  assert.throws(() => evaluateReview(sample, { scenes: [{ ...response.scenes[0], sha256: "bad" }, response.scenes[1]] }));
  assert.throws(() => evaluateReview(sample, { scenes: [{ ...response.scenes[0], reason: " " }, response.scenes[1]] }));
  assert.equal(evaluateReview(sample, { scenes: [{ ...response.scenes[0], verdict: "inconclusive" }, response.scenes[1]] }).outcome, "inconclusive");
  assert.equal(evaluateReview(sample, { scenes: [{ ...response.scenes[0], verdict: "fail" }, response.scenes[1]] }).outcome, "unverified");
});
async function fixture(fn) {
  const dir = await mkdtemp(join(tmpdir(), "dt-review-test-"));
  try {
    await mkdir(join(dir, "review-frames"));
    const video = join(dir, "video.mp4"), frame = join(dir, "review-frames", "scene-001.png");
    await writeFile(video, "test video"); await writeFile(frame, "test frame");
    const request = { version: 1, video: "video.mp4", videoSha256: await sha256(video),
      scenes: [{ index: 0, at: 1, say: "First", file: "scene-001.png", sha256: await sha256(frame) }] };
    const requestPath = join(dir, "review-request.json");
    await writeFile(requestPath, JSON.stringify(request));
    const hash = await sha256(requestPath);
    const report = { outcome: "pending_review", verificationMode: "external", assertionsOk: true,
      verifyOk: null, ok: false, video, reviewRequestSha256: hash };
    await writeFile(join(dir, "demo-report.json"), JSON.stringify(report));
    const verdicts = join(dir, "verdicts.json");
    await writeFile(verdicts, JSON.stringify({ requestSha256: hash, scenes: [
      { index: 0, sha256: request.scenes[0].sha256, verdict: "pass", reason: "expected state visible" }
    ] }));
    await fn({ dir, video, frame, verdicts });
  } finally { await rm(dir, { recursive: true, force: true }); }
}
test("finalization requires matching artifact hashes and cannot be repeated", async () => {
  await fixture(async ({ dir, verdicts }) => {
    assert.equal((await finalizeReview(dir, verdicts)).outcome, "verified");
    assert.equal(JSON.parse(await readFile(join(dir, "demo-report.json"))).verifyOk, true);
    await assert.rejects(() => finalizeReview(dir, verdicts), /No pending/);
  });
});
test("tampered frames and video cannot be approved", async () => {
  await fixture(async ({ dir, frame, verdicts }) => {
    await writeFile(frame, "changed");
    await assert.rejects(() => finalizeReview(dir, verdicts), /frame changed/);
  });
  await fixture(async ({ dir, video, verdicts }) => {
    await writeFile(video, "changed");
    await assert.rejects(() => finalizeReview(dir, verdicts), /Video changed/);
  });
});
test("script captions use measured clip times and reject overlap", () => {
  assert.equal(scriptSrt([{ at: 1, duration: 2, say: "Hello world" }]), "1\n00:00:01,000 --> 00:00:03,000\nHello world\n");
  assert.throws(() => scriptSrt([{ at: 1, duration: 2, say: "Hello" }, { at: 2, duration: 1, say: "World" }]), /Overlapping/);
  assert.throws(() => scriptSrt([{ at: 1, duration: 0, say: "Hello" }]));
});
test("local TTS rejects a non-loopback URL before running a provider", async () => {
  const dir = await mkdtemp(join(tmpdir(), "dt-speech-test-"));
  const old = process.env.DEMOTAPE_TTS_BASEURL;
  try {
    process.env.DEMOTAPE_TTS_BASEURL = "https://example.com/v1";
    assert.throws(() => synthesizeLocal("/nonexistent", "local", "", "text", dir, 0), /loopback/);
  } finally {
    if (old === undefined) delete process.env.DEMOTAPE_TTS_BASEURL; else process.env.DEMOTAPE_TTS_BASEURL = old;
    await rm(dir, { recursive: true, force: true });
  }
});
