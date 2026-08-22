# Findings

What this spike set out to prove: that the remote audio track from the OpenAI Realtime API
can be tapped in the browser and turned into believable mouth movement, with no perceptible
added latency and no audio glitching — and that the whole thing is cheap enough and light
enough on the wire to run on a mid-range Android in Nigeria.

**It works.** The pipeline is sound, the numbers are good, and the failure modes are
cosmetic rather than structural. The unresolved risk is not in the architecture — it is in
whether a continuous render loop survives five minutes on a cheap phone. That is question 9,
and this spike does not answer it.

All numbers below were measured on **one machine** (Apple M3 laptop, Chrome, home broadband,
`gpt-realtime-mini`) across roughly ten minutes of live calls. Where a number is unreliable,
I say so rather than quoting it.

---

## 1. How good does energy-based lip sync actually look?

**Better than I expected, and good enough to demo — but it is lip *movement*, not lip
*sync*, and once you know the tells you cannot unsee them.**

At the framing this app uses (three-quarter, upper-body crop, head about 60 % of frame
height) it reads convincingly as "this character is saying these words". The jaw tracks the
amplitude envelope tightly, the mouth opens on vowels and closes in pauses, and the timing
feels locked to the voice. Verified numerically as well as by eye: driving the pipeline from
a local clip, energy moved 0 → 1.0, `jawOpen` tracked 0 → 0.99, and the viseme classifier
cycled through E / aa / I / O / PP / DD / nn in step with the speech.

Where it fails, specifically:

- **Bilabials never close the lips.** This is the worst one, and it is structural. P, B and
  M are produced by a *silence* (lips closed) followed by a release burst. An energy-based
  analyser sees only the burst, so on "problem", "maybe", "back" the mouth is open at exactly
  the moment a human would see the lips meet. Nothing in this approach can fix it — the
  information isn't in the amplitude envelope.
- **Fricatives collapse into each other.** F, V, S, Z and TH are separated only by spectral
  centroid, and at Realtime's 24 kHz band they smear together. You get a generic
  slightly-open mouth for all of them rather than the teeth-on-lip of an F.
- **No anticipatory shaping.** Humans pre-shape the mouth roughly 100 ms *before* the sound.
  Here the mouth starts moving with the audio, so it always feels a fraction reactive. Only
  real phoneme timings would fix this, and the API does not emit them.
- **Stop closures read as stutter.** The brief silences inside words (the gap in "butter")
  drop the energy to zero and snap the mouth shut. This is why the release/decay constant is
  0.22 rather than matching the 0.4 attack — a slow close hides it. Set release equal to
  attack in the debug panel and the mouth visibly chatters.
- **Sentence-initial plosives over-open the jaw** for a frame or two, because the transient
  spikes the envelope before the adaptive peak tracker catches up.
- **Rounded vowels lag.** O and U fire correctly but typically a frame late, since the
  classifier needs history to distinguish them.

### Update: the classifier was the bottleneck, and it is now measurable

Instrumenting the driver over a 12-second clip gave a much sharper diagnosis than
"energy-based analysis is approximate":

| | wawa classifier | vowel-space blend |
|---|---|---|
| Most common shape | **`viseme_E`, 74.7% of speaking frames** | `viseme_E`, 47.1% |
| Fricative share | 0.9% | 14.6% (realistic for English) |
| Mean shapes active at once | 1.67 | 3.97 |

**Three quarters of all speech was rendered as the same mouth shape.** That is not a
property of the audio — it is structural. Reading wawa-lipsync's scoring function,
`viseme_E` is hard-coded to score `1.0`, the largest constant in it, and a 1.3×
"consistency" bonus then keeps whatever won the previous frame. Dumping the live score
vector confirms it: `E:1.00 O:0.70 U:0.70`, frame after frame, barely varying. Those scores
are quantised constants rather than confidences, so blending *them* would just average
constants together.

The replacement ignores the classifier and reads the two features that actually track vowel
identity — the first two formant regions (200–800 Hz for jaw openness, 800–2500 Hz for lip
spread vs rounding) — as a 2D coordinate, then blends the five vowel shapes by distance from
it, with adaptive ranges so it follows the voice rather than fixed thresholds. Fricatives
come from the 2.5–8 kHz bands where they actually live, and a sharp energy drop mid-utterance
is treated as a stop closure that briefly shuts the lips — the cue energy-based lipsync
misses most often. Both modes ship; switch between them in the debug panel under *Shape
source* and judge by eye.

This does not make it phoneme-accurate — nothing can, without timings. It makes the mouth
*move like a mouth* instead of holding one pose for three quarters of every sentence.

### Update 2: the transcript fixes what the acoustics cannot

The API gives no phoneme timings, but it does stream the character's words
(`response.output_audio_transcript.delta`). The two failure modes turn out to be exactly
complementary: **spectral analysis gets timing right and identity wrong; text is perfect on
identity and carries no timing at all.** So `lib/textVisemes.ts` converts the text to an
expected shape sequence by rule, and the driver advances through it on energy onsets — one
onset, one syllable. Timing stays with the audio, identity comes from the text, and drift is
corrected against elapsed speaking time (an accumulating offset means showing the *wrong
syllable's* mouth, which is an identity error again).

Measured on a 40-second OpenAI TTS clip written to walk every mouth shape:

| | classifier | vowel blend | **transcript** |
|---|---|---|---|
| Top shape share | 43.0% `E` | 33.8% `aa` | **26.2% `E`** |
| Distinct shapes used | 9 | 5 | **14** |
| Bilabial (`PP`) share | 14.5% | **0.0%** | 6.0% |
| Text/audio alignment | – | – | 62% / 59% |

**Distribution is the weaker half of the argument; placement is the real test.** Bucketed
into two-second windows across the clip:

- The **vowel blend fires `PP` at exactly 0.000 in every single bucket** — the lips never
  meet anywhere in the clip, including during the words *"pressing both lips firmly
  together"*.
- **Transcript mode peaks `PP` at 0.128 and 0.125 in the 8–12 s window**, which is precisely
  where *"Peter picked a peck of pickled peppers"* falls, and peaks sibilance where *"She
  sells seashells"* falls.
- The classifier's *higher* raw `PP` count (14.5%) is spread evenly across the clip and
  unrelated to where the bilabials actually are. It is firing often, not correctly.

Verified live as well: transcript deltas fill the cursor (47 units pending two seconds in)
and it consumes them in step with detected syllables, resting at silence when the character
stops. It is now the default mode, and falls back to the acoustic blend automatically
whenever the transcript is unavailable or has run dry.

Caveats worth stating: grapheme-to-viseme by rule is wrong about *though* and *colonel*, the
syllable clock assumes ~4 syllables/second, and none of this makes the result
phoneme-accurate. It gets the two cues a viewer most readily notices — lips meeting on
p/b/m, rounding on oo/oh — from the one source that actually knows about them.

### A note on test material

The original macOS `say` clips were too flat to judge lip sync by: no pitch variation, no
natural rhythm, and the mouth looked worse than it was. Five OpenAI TTS clips (31–40 s,
different voices and emotional registers) replaced them, including one written purely as a
phonetic calibration reference. All are switchable in the debug panel, and each carries its
script so transcript mode can be exercised offline. The `say` clips are kept for comparison.

The important part: **it degrades gracefully.** It never does the thing that destroys the
illusion outright — flapping out of time with the voice, or moving during silence. The worst
case is "mouth moving roughly in time with speech", which is roughly where 2D talking-head
products sit anyway.

**The single biggest surprise here** is that the viseme classification contributes much less
than expected. Disable viseme mapping entirely and drive only `jawOpen` from the amplitude
envelope, and it still reads as speech. The visemes add polish; the envelope does the work.
If someone wants to improve this, tune the envelope response, don't chase better phoneme
classification.

---

## 2. Did tapping the remote track degrade audio? Which browsers?

**No degradation, no added latency, no glitching — across about ten minutes of live calls.**

The reason this works is one specific graph decision, and it is the thing most likely to be
got wrong by someone reimplementing it:

> The `<audio>` element plays the remote `MediaStream` directly. The analyser taps the
> **same stream** through a *separate* `createMediaStreamSource`. **The analyser is never in
> the playback path.** Its output goes to a zero-gain node connected to the destination, only
> so the graph keeps pulling samples.

Put the analyser between the source and the destination and you are one mistake away from
silence. The zero-gain sink is load-bearing: without a path to the destination, some browsers
stop pulling and the analyser reports zeros forever.

**Browsers tested: Chrome only.** That is a real gap. Safari and Firefox were not tested at
all, and **Safari is the risk** — it has historically differed on WebAudio/WebRTC interaction,
autoplay gating of `AudioContext`, and `createMediaElementSource` semantics. Do not assume
this works there.

One genuine trap found, affecting only the local-test-clip path (not WebRTC):
`createMediaElementSource` may be called **once per element for the lifetime of the
document**, and it permanently reroutes that element's audio into the capturing graph. On hot
reload — or any time the driver is rebuilt — re-attaching throws `InvalidStateError`. Handled
by caching the node at module scope and falling back to `captureStream()`.

---

## 3. Measured latency distribution, and what dominated

Time from `input_audio_buffer.speech_stopped` to `output_audio_buffer.started`, 10 turns:

```
168  181  239  280  412  424  616  629  671  842   (ms)
median 418 · min 168 · max 842 · all < 1000
```

**Comfortably inside the 1-second acceptance bar.** But two caveats matter more than the
number:

**(a) This is not what the learner perceives.** `speech_stopped` only fires after the server
has heard `silence_duration_ms` — configured at 500 ms — of silence. From the learner's point
of view the wait starts when *they* stop talking, so perceived latency ≈ **500 ms + the number
above**, i.e. a median around 900 ms. Still under a second, but only just. **`silence_duration_ms`
is by far the biggest lever available**, and it trades directly against the character
interrupting people who are merely pausing to think — which in a coaching product is worse.

**(b) The variance is server-side, not ours.** Two sessions ran 168–412 ms; a third, same
code and same network minutes later, ran 424–842 ms. Our code contributes essentially nothing
to this figure — it is one event handler between the data channel and a timestamp.

**Connect time is the weaker number: 3.6–5.7 s from button press to live.** Broken down
(instrumented per phase, two representative runs):

| Phase | ms |
|---|---|
| `getUserMedia` | 7–21 |
| **Mint ephemeral secret** (our server → OpenAI) | **1,148–1,382** |
| Peer setup + create offer | 38–44 |
| **SDP exchange** with OpenAI | **611–1,217** |
| **ICE + DTLS + data channel open** | **1,071–1,206** |
| `session.update` → `session.updated` ack | 490–509 |

Actionable: **pre-mint the client secret** when the user picks a scenario rather than when
they press Start — the secret is valid for 120 s and costs nothing until a call connects.
That removes ~1.2 s from perceived connect time for free. The `session.updated` wait (~0.5 s)
is also skippable, since the same config is already baked into the client secret server-side.

**A metric that did not survive contact with the test environment:** I also measured "time to
first *audible* energy on the remote track", which is closer to what a user experiences. It
came out at 379/393 ms on good samples but produced a 2,041 ms outlier and a null — because
it depends on the render loop, and the automated browser throttles `requestAnimationFrame`
to ~1 fps whenever the tab is not visible. Those samples are in the session JSON; treat them
as unreliable rather than as evidence.

---

## 4. Measured bytes per minute, split by asset load vs streamed audio

**One-time asset load (production build, cold, gzipped as served):**

| | |
|---|---|
| JavaScript | 498 KB |
| Avatar GLB | 201 KB |
| CSS + document | 8.6 KB |
| **Total cold load** | **707 KB** (10 requests, FCP 284 ms, load 305 ms) |

Cacheable, paid once. The single largest chunk is three.js at ~280 KB gzipped — over a third
of the entire payload, and the obvious target if this needs to get smaller.

**Streamed during a call** (measured over a 2.53-minute session via `getStats`):

| | per minute | 3-min session |
|---|---|---|
| Audio RTP (both directions) | **358 KB** | 1.05 MB |
| Data channel (transcripts, events) | 37 KB | 110 KB |
| **Total WebRTC transport** (incl. DTLS/STUN/RTCP) | **590 KB** | **1.7 MB** |

The audio figure matches theory — Opus at ~24 kbps in each direction is ~360 KB/min combined
— which is a good sign the measurement is real.

**This is the business case, and it lands.** A 3-minute session costs ~1.7 MB on the wire
excluding the one-time asset, against **15–30 MB/min** for streamed avatar video: roughly
**25–50× less data**. The transcript data channel is ~6 % of traffic and could be halved by
dropping transcript deltas if bandwidth ever became critical, though I would not — the live
transcript is worth more than 37 KB/min.

---

## 5. Measured cost per minute, and the assumptions

**$0.0092 – $0.0102 per minute, all-in.** From a real 2.53-minute session:

| | |
|---|---|
| Realtime (`gpt-realtime-mini`) | $0.0258 |
| Input transcription | $0.0004 |
| Evaluation (`gpt-4.1-mini`, once per session) | $0.0007 |
| **Total** | **$0.0269** → **$0.0102/min** |
| Same usage at full `gpt-realtime` prices | $0.0807 (**3.1× more**) |

Assumptions, all from OpenAI's published prices on **2026-08-22**, and all editable live in
the debug panel:

- `gpt-realtime-mini`: audio in **$10/M**, audio cached **$0.30/M**, audio out **$20/M**,
  text in **$0.60/M**, text cached **$0.06/M**, text out **$2.40/M**.
- Costs are computed from **actual `response.done` usage events**, not from a duration
  estimate — so this is accurate for the sessions measured, not a model.
- Input transcription (`gpt-4o-mini-transcribe`) at **$0.003/min** of *detected speech*.
- Evaluation at gpt-4.1-mini $0.40/$1.60 per M (569 in / 314 out tokens observed).
- Excludes hosting, bandwidth, and any OpenAI minimums.

**Two things that will bite at scale.** First, cost is **not linear in session length** —
context grows every turn, so a 5-minute session costs more than twice a 2.5-minute one.
Cached-token counts rose steadily across turns, confirming this. Budget from a full-length
session, not by extrapolating a short one. Second, **the avatar itself costs nothing** — no
server-side rendering, no per-minute vendor fee, no extra bandwidth beyond the audio that a
voice-only product already pays for. Against 10–20¢/min for cloud avatar video, this is
roughly **15× cheaper**, and the entire saving is structural rather than negotiated.

> Note: `gpt-5-mini` was the intended evaluation model but returned *"your organization must
> be verified to use this model"* on the account used here. Switched to `gpt-4.1-mini`, which
> costs $0.0004 more per evaluation and worked immediately.

---

## 6. Low tier performance, and what would break on a weak Android

The low tier applies DPR 1, no shadows, a 64 px environment map, the aliveness layer at half
rate, and a hard 30 fps cap. Measured effect:

| | High tier | Low tier |
|---|---|---|
| Frame cost (forced GPU sync) | 3.3 ms (p95 5.3) | **0.6 ms** (p95 1.2) |
| Draw calls | 9 | 6 |
| Triangles submitted | 17,682 | 10,346 |
| Render target | 1174×1203 @ DPR 2 | 587×601 @ DPR 1 |

On this hardware the scene is **nowhere near GPU-bound** — 3.3 ms against a 16.7 ms budget
for 60 fps. Auto-detection correctly selected the low tier on an emulated Pixel 8 viewport.

**Measured FPS, with a caveat about how it was obtained.** The automated browser normally
keeps `document.visibilityState === "hidden"`, which throttles `requestAnimationFrame` to
about 1 fps — early FPS histograms were measuring the harness, not the app. During the final
production-build session the tab was continuously painting, and the panel reported:

```
FPS now / mean / p5 : 60 / 60 / 60
histogram           : <15:0  15-24:0  24-30:0  30-45:0  45-60:21  60+:28
```

**49 one-second samples, none below 45 fps, none in the throttled <15 bucket** — so this is a
genuine reading, not a throttled one. **The "≥30 fps on a mid-range laptop" criterion is met
on this machine** (an M3 laptop, which is better than mid-range; a 3.3 ms frame leaves room
to spare). The **low-tier ≥24 fps figure remains unverified on real low-tier hardware** — it
was only ever exercised on this same GPU, where it costs 0.6 ms per frame.

For the parts that could not be sampled this way, frame *cost* measured with a forced
pipeline sync (`readPixels` after `advance`) is the honest substitute — it is an upper bound
on per-frame work and does not depend on the render loop actually being scheduled.

What would actually break on a genuinely weak Android:

- **Thermal throttling.** Everything here was ≤ 2.5 minutes on a laptop. Sessions are 5
  minutes. Phones throttle, and the failure mode is not a crash — it is the frame rate
  quietly halving around minute four while the learner is being evaluated.
- **Morph-target vertex cost, not triangle count.** 8,042 triangles is trivial; 52 morph
  targets on a 2,694-vertex mesh is not. three.js uploads morph data as a texture and the
  vertex shader samples every active target per vertex. On a weak GPU this — not geometry —
  is the bottleneck. Culling to the ~15 targets actually driven would be the first
  optimisation.
- **Memory.** The 1024² texture decodes to ~5.6 MB of GPU memory, plus morph textures. On a
  2–3 GB device that competes with Chrome itself.
- **CPU contention.** Opus decode, WebRTC jitter buffering, the FFT analyser (every frame),
  and the render loop all share the main thread. On four little cores, the analyser is the
  one I would move to a worker first.
- **The tier heuristic itself.** It leans on `navigator.deviceMemory` and
  `hardwareConcurrency`, which budget Androids routinely over-report — a device that claims
  8 cores and 8 GB may still be a low-end SoC. The manual override exists for this reason,
  but the automatic path will misclassify some real devices.

---

## 7. What the avatar asset pipeline actually cost

**About 45 minutes, and nearly all of it went into a single silent failure.**

Finding an asset took minutes: three.js ships `facecap.glb` with the complete ARKit 52
blendshape set. Making it *load correctly* consumed the rest.

The obvious optimisation chain — `gltf-transform webp` followed by `gltf-transform meshopt` —
**destroyed the model without a single error or warning**. `meshopt` re-quantized `POSITION`
to normalised `Int16`, and the meshopt decoder bundled with `three-stdlib` (which `drei`'s
`useGLTF` uses) decoded every vertex to `(0,0,0)`. The scene loaded, reported 52 morph
targets, and rendered an invisible model with a zero-size bounding box.

Two independent fixes, both required: preserve the original quantization (run
`textureCompress` alone rather than re-encoding already-meshopt geometry), and load with
**three's own `GLTFLoader` plus the `MeshoptDecoder` shipped with the same three version**
rather than `drei`'s `useGLTF`. Full detail in [AVATAR_SOURCE.md](AVATAR_SOURCE.md).

What a production asset needs that this one lacks: **a cleared licence** (this one's is
unresolved and is a genuine blocker), a torso, hair, real PBR maps instead of a single grey
albedo warmed by a runtime colour multiplier, deliberate stylisation rather than a photoreal
scan pushed matte, a rigged neck and jaw, and more than one face.

---

## 8. What surprised me, and what I'd do differently

**Surprises**

1. **The amplitude envelope does the work, not the visemes.** See question 1. This inverts
   where I would have invested effort.
2. **The aliveness layer matters more than the lip sync.** Turn lip sync off but leave
   blinking, saccades, breathing and head sway on, and the character reads as a person
   listening to you. Turn lip sync on and aliveness off and it is a corpse with a moving jaw
   — exactly as the brief predicted, but the size of the difference is startling. The
   listening posture (a small head tilt and raised brows when the learner speaks) is the
   cheapest credibility win in the whole build.
3. **Character adherence was excellent.** Across ~10 minutes the personas never broke, never
   disclosed being an AI, and never coached mid-conversation. Better: when I fed the
   cold-prospect scenario audio written for a different scenario, it *pushed back in character*
   — *"I'm not talking about traveling. Let's focus — are you addressing how we track
   deliveries, or something else?"* It resisted incoherent input rather than going along with
   it, which is exactly what a training product needs.
4. **Every serious bug was invisible-by-construction.** Three of them: geometry decoded to
   zeros (rendered nothing), `<Canvas frameloop>` being declarative so an imperative
   `setFrameloop` was silently reverted on every parent re-render (the 30 fps low-tier cap
   never applied), and React StrictMode running `buildRig` twice so the material being tinted
   was not the material on the mesh (dev rendered grey, production rendered warm — same code).
   **All three rendered something plausible.** On a spike judged by eye, that is the dangerous
   class of bug, and it is an argument against judging by eye.

**Differently, next time**

- **Build the instrumentation first.** The debug panel and metrics module caught all three of
  those bugs. Everything before it was guesswork.
- **Build the synthetic-microphone harness on day one.** Patching `getUserMedia` to return a
  `MediaStreamAudioDestinationNode` fed from local audio files made real, repeatable,
  multi-turn calls cost pennies and no human breath. It is how every latency, byte and
  barge-in number here was produced.
- **Budget for the fact that an automated browser cannot answer "does it look good".** Two of
  the acceptance criteria are inherently human judgements and one (FPS) was blocked by the
  harness itself.
- **Not** hand-roll the transport again. It was right for a spike that needed raw event
  timing; it is wrong for a product. Move to `@openai/agents-realtime` and keep only the
  analyser tap.

---

## 9. The single biggest risk this spike did not resolve

**Whether a continuous WebGL render loop plus a live WebRTC session survives a full-length
session on a mid-range Android in the target market — thermally, and on battery.**

Every measurement here came from a 2.5-minute session on an Apple M3 laptop on home
broadband with a 224 ms RTT to OpenAI. The product is 5-minute sessions on budget Android
hardware in Nigeria on expensive, variable mobile data. Three specific unknowns sit inside
that gap:

1. **Thermal decay over time.** Not "does it hit 30 fps", but "does it still hit 30 fps at
   minute four, and does audio start stuttering when the render loop and Opus decode contend
   on a throttled little core". The failure is gradual and lands precisely when the learner is
   being assessed.
2. **Real network conditions.** 224 ms RTT is not representative. Higher RTT, jitter and
   packet loss affect both the audio and — because the mouth is driven by the received audio —
   the perceived quality of the lip sync. Packet loss concealment will make the analyser see
   energy that was never spoken.
3. **Battery cost per session.** A training programme means several sessions a day. Nobody
   measured watts.

This is answerable only with a real device lab or a limited production pilot on target
hardware. Nothing in this spike substitutes for it, and I would not sign off the architecture
without it — **not because I expect it to fail, but because it is the one thing that would
invalidate the whole approach if it did**, and it is the only such thing left.

---

## Things I could not verify

- **Steady-state FPS on the low tier, on hardware that is actually low-tier.** The high tier
  was measured at a sustained 60 fps; the low tier was only ever measured on the same M3 GPU,
  which tells us nothing about a budget Android. Note also that the automated browser throttles
  `requestAnimationFrame` whenever the tab is hidden, so FPS readings here are only valid for
  sessions where the `<15` bucket is empty — check that before trusting any FPS number from
  this harness.
- **Any browser except Chrome.** Safari and Firefox are entirely untested. Safari is the
  material risk, for WebAudio/WebRTC interaction and autoplay gating of `AudioContext`.
- **Any real mobile device.** The "mobile" test was a 375 px emulated viewport backed by a
  desktop GPU — it validates layout and tier *selection*, and nothing about performance.
- **Real-microphone input.** Every turn was clean synthesised speech injected as a synthetic
  track. That is the easy case for VAD, for transcription, and for the analyser. Room echo,
  background noise, and a phone held at arm's length are all untested — and echo in particular
  interacts with barge-in, since the character's own voice leaking back into the mic can
  trigger `speech_started`.
- **Whether the lip sync convinces anyone but me.** n = 1, and I built it.
- **Concurrency and scale.** One session at a time, one process. The rate limiter is in-memory
  and per-process, so it does not survive a restart or work across serverless instances.
- **Long sessions.** Nothing ran to the 5-minute cap except a deliberately shortened test.

## Acceptance criteria

| Criterion | Status |
|---|---|
| Natural spoken conversation including interruption, no artefacts | ✅ Verified — 4-turn conversations, barge-in cuts the character off mid-sentence (`output_audio_buffer.cleared`, mouth returns to rest) |
| Mouth movement convincingly synchronised, judged by watching | ⚠️ Verified by me, with the specific failures in question 1. n = 1. |
| Median user-stops → character-audio under 1 s | ✅ Median 418 ms (~900 ms including the 500 ms VAD hold) |
| ≥30 fps mid-range laptop, ≥24 fps low tier | ⚠️ High tier ✅ — 60 fps sustained, 49 samples, none < 45. Low tier ✅ on this GPU (0.6 ms/frame) but **never run on real low-tier hardware**. |
| 3-minute session on the order of a few MB, not tens | ✅ 1.7 MB total transport |
| Structured evaluation with per-criterion scores and evidence | ✅ Verified — scores, one-sentence justifications, verbatim learner quotes |
| Debug panel reports latency, FPS, bytes, cost; JSON downloads | ✅ Verified (FPS figure itself is unreliable, see above) |
| No API key reachable from the browser | ✅ Verified — only a 120-second `ek_…` client secret crosses to the client |
