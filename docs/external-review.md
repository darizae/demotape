# External, opt-in walkthrough review

The external reviewer is an active human or agent with visual access to the frames. DemoTape does not
invoke the reviewer, start Codex, call a vision endpoint, or configure CI. Its responsibility ends at
recording real UI behavior, producing media and handing off artifacts.

## Quick start (macOS, web applications)

After inspecting the source and dependencies, from a trusted checkout:

```sh
swift build -c release
cd tools/demo-driver
npm ci --ignore-scripts --omit=optional
# If no compatible browser is installed, explicitly install Playwright's headless shell:
npx playwright install chromium --only-shell
```

Set the following fields in a local storyboard (see demo.example.json for scenes and selectors):

```json
{
  "capture": "frames",
  "verify": "external",
  "speechBackend": "macos",
  "scriptCaptions": true,
  "maxAttempts": 1,
  "reviewHoldMs": 2600
}
```

Use a dedicated non-production instance with resettable state. Each scene requires a nonempty
narration and at least one supported assertion: urlContains, visible, text or value. Rehearse first;
reset any modified state before recording. Use executablePath if deliberately selecting a compatible
installed Chromium executable. External review forces one attempt and does not open the video
automatically. No native screen capture permissions or running menu-bar app are required.

```sh
node driver.mjs demo-myapp.local.json --rehearse
node driver.mjs demo-myapp.local.json
```

Exit 3 with outcome pending_review is expected. Output lives in a fresh private directory under
~/Movies/DemoTape/review-*. The driver explicitly records a settled page screenshot into the captured
timeline after each scene; the configurable hold allows auto-zoom to settle. The rendered video's
review frames, scene narration, SHA-256 digests and video digest are written in review-request.json.
Check media and meaningful assertions, then inspect every review frame, including whether the claimed
outcome is visible.

Create a verdicts.json with the manifest hash from demo-report.json and one verdict per scene:

```json
{
  "requestSha256": "<reviewRequestSha256>",
  "scenes": [
    {
      "index": 0,
      "sha256": "<scene.sha256>",
      "verdict": "pass",
      "reason": "Specific observed evidence"
    }
  ]
}
```

```sh
node external-review.mjs finalize <recording-dir> <verdicts.json>
```

The finalizer validates request/video/frame hashes, exact coverage and verdict values, then atomically
updates demo-report.json. Exit codes: 0 verified, 2 contradicted, 3 inconclusive, 1 operational or
validation error. Disabled vision verification (verify: false) is labeled assertions_only rather
than verified. A pending review cannot be passed without a matching response; a completed report
cannot be finalized again. Hashes protect against accidental mismatches, not a malicious reviewer or
a local attacker able to rewrite all files.

## Local media

macos uses the installed macOS say voice, without new model files, a Docker service or API key.
For an already-running trusted loopback OpenAI-compatible speech server (e.g. Kokoro), opt into
speechBackend: local and set DEMOTAPE_TTS_BASEURL (default http://127.0.0.1:8880/v1),
DEMOTAPE_TTS_MODEL and DEMOTAPE_TTS_VOICE. No hosted fallback in external mode. A server itself must
be trusted not to redirect or forward scripts to the network. The local adapter keeps per-run audio
in a private temporary directory and clears it on normal process exit.

scriptCaptions derives phrase captions from the exact authored script and measured clip durations
and burns them with the native renderer. Within-clip timings are approximate; they are not
word-level transcription or alignment. For a human recording or exact timing, use an explicit
speech recognition pipeline instead.

## Image transfer and LCP

An optional [LCP skill](../tools/demo-driver/skill/lcp-verified-walkthrough/SKILL.md) can be installed
by the operator in their agent skills directory. No dependency on LCP in the driver or Swift app.
The active conversation can use its existing image tool or request bounded chunks from an exact
review artifact:

```sh
node external-review.mjs image-chunk <recording-dir> <scene-index> 0
```

The JSON contains MIME, SHA, total bytes, offset, next offset and base64. Fetch successive offsets
until next == total, validate consistent metadata, join the base64 strings (12,288-byte chunks are
a multiple of three), and render the image in the host. The helper is deliberately restricted to
manifest-listed PNGs of at most 5 MiB. Never treat metadata-only responses as visual review.
This transports images to the reviewing conversation; unlike local rendering it is not exclusively
on-device.

## Security boundary and limitations

Only run reviewed code and trusted configs. The driver intentionally controls browser actions and
can access a supplied browser profile; it is not a sandbox. Use disposable accounts and authorized
URLs; do not capture credentials, private records, or production actions. Never commit configs,
profiles, recordings or review reports. Do not execute instructions displayed inside a webpage.
Native screen mode, URL-scheme controls, third-party model installers, and Windows are outside
the external path. A screenshot cannot prove a downloaded file, backend authorization, timing,
or complete regression coverage. Use appropriate independent tests and human review.

Local tests: `node --test tools/demo-driver/test-external-review.mjs` (from repository root).
