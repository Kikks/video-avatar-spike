# Web avatar layer for voice training simulations — MVP spike

A throwaway validation spike. One page: pick a scenario, talk to an AI roleplay character
rendered as a 3D avatar in your own browser, interrupt it, end the session, get a scored
evaluation. **Only audio crosses the network** — no rendered video of the character is
streamed from anywhere.

**Verdict: the architecture works.** Read [FINDINGS.md](FINDINGS.md) — that is the actual
product of this exercise. This file is how to run it.

## Quick start

```bash
pnpm install
```

Put a server-side key in `.env.local` (never `NEXT_PUBLIC_`):

```bash
echo "OPENAI_API_KEY=sk-..." > .env.local
```

```bash
pnpm dev
```

Open http://localhost:3000, allow the microphone, press **Start session**. Press **`**
(backtick) for the debug panel — that panel is the real deliverable of the spike.

Requires Node LTS and pnpm. WebGL2 and a microphone. No database, no accounts, no tests.

## Headline numbers

Measured on this machine (Apple M3, Chrome, home broadband, `gpt-realtime-mini`). Full
method and caveats in [FINDINGS.md](FINDINGS.md).

| | |
|---|---|
| Time from user stops speaking → character's first audio | **median 418 ms** across 10 turns (168–842 ms) |
| Cold load, production build | **707 KB** (498 KB JS, 201 KB avatar), FCP 284 ms |
| Streamed audio during a call | **358 KB/min** (590 KB/min counting all WebRTC transport) |
| 3-minute session, total network | **≈ 1.7 MB** excluding the one-time asset load |
| Cost | **$0.0092–0.0102 / min** all-in |
| Frame rate / cost | **60 fps sustained** high tier; 3.3 ms per frame (0.6 ms low tier) — not GPU-bound |
| Avatar | 8,042 tris, 52 ARKit blendshapes, 9 draw calls |

For comparison, the cloud avatar-video approach this was meant to replace runs roughly
10–20¢/min and 15–30 MB/min. This is **~15× cheaper and ~25× lighter on the wire**.

## How it works

```
microphone ──getUserMedia──► RTCPeerConnection ──► OpenAI Realtime API
                                    │  ◄── remote audio track
                                    │
              ┌─────────────────────┴───────────────────┐
              ▼                                         ▼
        <audio> element                    AudioContext.createMediaStreamSource
        (what you hear)                              │
                                            wawa-lipsync analyser
                                                     │ viseme + energy
                                                     ▼
                                    React Three Fiber <Canvas>
                                    ARKit morph targets + aliveness layer

RTCDataChannel "oai-events" ◄──► session config, transcripts, lifecycle
```

Server: `POST /api/realtime/session` mints an ephemeral client secret (and registers the
call so it can be force-hung-up at the cap); `POST /api/evaluate` scores the transcript
with a cheap text model.

### Why a hand-rolled `RTCPeerConnection` instead of the Agents SDK

`@openai/agents-realtime` would have worked — it exposes `connectionState.peerConnection`,
an `audioElement` option and a `changePeerConnection` hook, so the remote track is
reachable. It was rejected anyway: it wraps the connection in RealtimeAgent/RealtimeSession
abstractions (its own `session.update` payloads, history management, response sequencing)
that sit exactly where this spike needs transparency — raw event timing, the SDP handshake,
and the `output_audio_buffer.*` events that drive both barge-in and the latency metric.
`lib/realtime.ts` is ~150 lines of protocol and mirrors the SDK's own transport (verified
against its v0.17.0 source and the live docs on 2026-08-22). **For production, use the SDK**
— this trade-off is right for a spike and wrong for a product.

### The constraint this design exists to work around

The Realtime API emits **no phoneme or word timings**. There is no viseme output. Mouth
shapes are therefore inferred in the browser from the audio signal itself — frequency-band
energy via `wawa-lipsync`, mapped onto ARKit morph targets in `lib/lipsync.ts`. This is
approximate by construction. How well it actually holds up is question 1 in FINDINGS.

## Layout

```
app/
  page.tsx                        composition root, session state, layout
  api/realtime/session/route.ts   ephemeral secret; rate limit; PUT/DELETE call lifecycle
  api/evaluate/route.ts           transcript → structured evaluation (zod-validated)
components/
  Avatar.tsx        GLB load, morph-target mapping, per-frame driver
  AvatarScene.tsx   Canvas, lighting, camera, quality tiers
  SessionControls.tsx  TranscriptPanel.tsx  EvaluationReport.tsx  DebugPanel.tsx
lib/
  realtime.ts   WebRTC + event handling      lipsync.ts   analyser tap, visemes, smoothing
  aliveness.ts  blink/saccade/breath/sway    scenarios.ts three zod-validated scenarios
  deviceTier.ts quality tiers                metrics.ts   FPS, latency, bytes, cost, summary
  morphs.ts     naming-convention mapping    useSession.ts session orchestration
public/avatars/facecap.glb        see AVATAR_SOURCE.md
public/test/*.m4a                 local clips for driving the pipeline without the API
```

## Security

- The API key exists only in a server-side env var, is used only in the two route handlers,
  and is never returned in a response body. Verified: no `NEXT_PUBLIC_` key, and the browser
  only ever receives a `ek_…` client secret with a **120-second** lifetime.
- **Rate limit** on session minting: 10 per IP per hour, in-memory (per process; resets on
  restart). Verified returning 429 + `Retry-After`.
- **Session cap: 5 minutes**, enforced twice — a client timer that tears down the peer
  connection and releases the microphone, and a server-side timer that calls OpenAI's
  hangup endpoint (cap + 15 s grace) in case the client never comes back. Verified firing
  at 25,010 ms against a temporarily-shortened cap.
- The microphone is released on end, on cap, on failure, and on `pagehide`.

## Design notes

**Palette and type.** This is a practice room for someone who is about to be evaluated, so
the interface should lower the stakes, not raise them. That ruled out the default dark
dashboard with a neon accent — high contrast and saturated accents read as *alarm*, and
this screen is showing someone their own performance. Instead: warm paper neutrals
(`#f4f0e8` → `#e0d8c8`) that recede behind the character, a single muted sage
(`#4f7d6a`) reserved for the one primary action, and clay (`#b4563c`) used **only** for
ending a session and for errors — so colour carries one meaning each. Type is the
platform's own humanist sans (SF / Segoe / Roboto), which costs zero bytes on a metered
Nigerian mobile connection — a web font would have been a rounding error against the
avatar, but "free" beats "small" when the whole argument is bandwidth.

**Character look.** Stylised, not photoreal: the model is pushed matte and warm rather than
skin-accurate, because at this fidelity photorealism lands in the uncanny valley, and a
coaching product cannot afford a character the learner distrusts. Perceived quality here
comes from lighting, not polygons — a soft key slightly off-axis, a warm rim light behind
the right shoulder doing most of the work to separate the head from the backdrop, low
roughness on the eyes so they catch a specular highlight, ACES filmic tone mapping, a
three-quarter upper-body crop framed like a good video call. The environment is a
procedural `Lightformer` studio, so image-based lighting costs **zero network bytes**
(an HDRI would have cost more than the avatar).

**Quality floor.** Responsive to a 375 px viewport (verified, no horizontal overflow),
visible keyboard focus rings, and `prefers-reduced-motion` damps the aliveness layer to
35 % and disables non-essential UI motion.

## Debug panel (press `` ` ``)

Live FPS/DPR, connection and ICE state, per-viseme bars, latency samples with a median,
byte counters split by audio / data channel / transport, usage-based cost with the price
table and assumptions written next to the number, and a rolling event log. Toggles for lip
sync, each aliveness layer, smoothing/gain/threshold sliders, quality-tier override, and
skin material. **Download JSON** writes the full session summary (also printed to the
console on every session end).

There is also a *"Play local test clip through the pipeline"* button, which drives the
whole analyser → morph-target path from a local audio file with **no API session** — the
cheapest way to tune smoothing by eye.

## Non-goals

No accounts, database, session history, multi-character or multi-language support, admin
UI, analytics, CI, deployment config, or tests. No ElevenLabs, no cloud avatar vendor.
Nothing here is refactored for reuse — it is a spike, and it should be thrown away.
