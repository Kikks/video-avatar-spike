/**
 * Hand-rolled WebRTC client for the OpenAI Realtime API.
 *
 * Why not the official Agents SDK (@openai/agents-realtime)?
 * It DOES expose what we need (`connectionState.peerConnection`, an `audioElement`
 * option, a `changePeerConnection` hook), so it would have worked. But it wraps the
 * connection in a RealtimeAgent/RealtimeSession abstraction (its own session.update
 * payloads, history management, response sequencing) that sits exactly where this
 * spike needs transparency: raw event timing, the SDP handshake, and the
 * output_audio_buffer.* events. The protocol below is ~150 lines and mirrors the
 * SDK's own transport (verified against its source, v0.17.0, and the live docs on
 * 2026-08-22):
 *
 *   POST /api/realtime/session        -> ephemeral client secret (our server)
 *   POST https://api.openai.com/v1/realtime/calls  (SDP offer, Bearer ek_...) -> SDP answer
 *   RTCDataChannel "oai-events"       <-> JSON events
 */

export type RealtimeServerEvent = { type: string; event_id?: string } & Record<string, unknown>;

export type ConnectionStatus = "idle" | "connecting" | "connected" | "closed" | "failed";

export type ConnectionSnapshot = {
  status: ConnectionStatus;
  connectionState: RTCPeerConnectionState | "new";
  iceConnectionState: RTCIceConnectionState | "new";
  iceGatheringState: RTCIceGatheringState | "new";
  dataChannelState: RTCDataChannelState | "none";
  callId: string | null;
  model: string | null;
};

export type RealtimeFailureCode =
  | "mic-denied"
  | "mic-unavailable"
  | "server-misconfigured"
  | "rate-limited"
  | "secret-failed"
  | "sdp-failed"
  | "connect-timeout"
  | "connection-failed"
  | "connection-dropped";

export class RealtimeFailure extends Error {
  code: RealtimeFailureCode;
  detail?: string;
  constructor(code: RealtimeFailureCode, message: string, detail?: unknown) {
    super(message);
    this.name = "RealtimeFailure";
    this.code = code;
    if (detail instanceof Error) this.detail = detail.message;
    else if (typeof detail === "string") this.detail = detail;
    else if (detail !== undefined) this.detail = safeString(detail);
  }
}

export type CloseReason = "user" | "cap" | "failure" | "unmount";

export type WebRtcByteStats = {
  at: number;
  audioBytesReceived: number;
  audioBytesSent: number;
  audioPacketsReceived: number;
  audioPacketsLost: number;
  jitterMs: number;
  dataChannelBytesReceived: number;
  dataChannelBytesSent: number;
  dataChannelMessagesReceived: number;
  transportBytesReceived: number;
  transportBytesSent: number;
  rttMs: number | null;
};

type SecretResponse = {
  clientSecret: string;
  expiresAt: number | null;
  model: string;
  sessionConfig: Record<string, unknown>;
  sessionCapMs: number;
};

export interface RealtimeClientOptions {
  scenarioId: string;
  audioElement: HTMLAudioElement;
  onServerEvent: (event: RealtimeServerEvent, receivedAt: number) => void;
  onClientEvent?: (event: Record<string, unknown>, sentAt: number) => void;
  onRemoteStream: (stream: MediaStream) => void;
  onConnection: (snapshot: ConnectionSnapshot) => void;
  /** Fatal, post-connect failures (ICE failed, connection dropped). The caller should tear down. */
  onFailure: (failure: RealtimeFailure) => void;
  onClosed: (reason: CloseReason) => void;
}

const CALLS_URL = "https://api.openai.com/v1/realtime/calls";
const CONNECT_TIMEOUT_MS = 15_000;
const SESSION_ACK_TIMEOUT_MS = 8_000;
const DISCONNECT_GRACE_MS = 8_000;

export class RealtimeClient {
  /** Wall-clock ms per connect phase. Populated during connect(); read after. */
  readonly phases: Record<string, number> = {};
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private mic: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;
  private status: ConnectionStatus = "idle";
  private callId: string | null = null;
  private model: string | null = null;
  private closed = false;
  private responseInProgress = false;
  private assistantSpeaking = false;
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private sessionUpdatedResolve: (() => void) | null = null;

  constructor(private readonly opts: RealtimeClientOptions) {}

  get isAssistantSpeaking() {
    return this.assistantSpeaking;
  }
  get isResponseInProgress() {
    return this.responseInProgress;
  }
  get microphone() {
    return this.mic;
  }
  get remote() {
    return this.remoteStream;
  }
  get currentCallId() {
    return this.callId;
  }
  get peerConnection() {
    return this.pc;
  }

  snapshot(): ConnectionSnapshot {
    return {
      status: this.status,
      connectionState: this.pc?.connectionState ?? "new",
      iceConnectionState: this.pc?.iceConnectionState ?? "new",
      iceGatheringState: this.pc?.iceGatheringState ?? "new",
      dataChannelState: this.dc?.readyState ?? "none",
      callId: this.callId,
      model: this.model,
    };
  }

  /**
   * Full connect sequence. Throws RealtimeFailure on any pre-connect failure.
   * Post-connect failures arrive through onFailure.
   */
  async connect(): Promise<void> {
    if (this.status !== "idle") throw new Error("RealtimeClient.connect() called twice");
    this.setStatus("connecting");
    let mark = performance.now();
    const phase = (name: string) => {
      const now = performance.now();
      this.phases[name] = now - mark;
      mark = now;
    };

    // 1. Microphone first: if this is denied, nothing else should be charged.
    try {
      this.mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
    } catch (err) {
      const name = (err as DOMException | undefined)?.name;
      if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
        throw this.fail("mic-denied", "Microphone access was denied.", err);
      }
      throw this.fail("mic-unavailable", "No usable microphone was found.", err);
    }
    phase("microphone");
    if (this.closed) return;

    // 2. Ephemeral client secret from our server (the only place the API key lives).
    let secret: SecretResponse;
    try {
      const res = await fetch("/api/realtime/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenarioId: this.opts.scenarioId }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<SecretResponse> & {
        error?: string;
        detail?: string;
      };
      if (res.status === 429) {
        throw this.fail("rate-limited", body.error ?? "Too many sessions from this address. Try again later.");
      }
      if (res.status === 500 && body.error?.includes("OPENAI_API_KEY")) {
        throw this.fail("server-misconfigured", body.error);
      }
      if (!res.ok || !body.clientSecret) {
        throw this.fail("secret-failed", body.error ?? `Could not create a session (${res.status}).`, body.detail);
      }
      secret = body as SecretResponse;
    } catch (err) {
      if (err instanceof RealtimeFailure) throw err;
      throw this.fail("secret-failed", "Could not reach the session endpoint.", err);
    }
    phase("clientSecret");
    if (this.closed) return;
    this.model = secret.model;

    // 3. Peer connection, local mic track, data channel.
    const pc = new RTCPeerConnection();
    this.pc = pc;
    pc.onconnectionstatechange = () => this.handlePeerState();
    pc.oniceconnectionstatechange = () => this.handlePeerState();
    pc.onicegatheringstatechange = () => this.emitConnection();
    pc.ontrack = (ev) => {
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      this.remoteStream = stream;
      // Playback path: plain <audio> element. The lipsync analyser taps the same
      // MediaStream separately; it must not sit in this path.
      this.opts.audioElement.srcObject = stream;
      void this.opts.audioElement.play().catch(() => {
        /* autoplay is allowed after the Start click; ignore transient errors */
      });
      this.opts.onRemoteStream(stream);
    };
    const micTrack = this.mic.getAudioTracks()[0];
    pc.addTrack(micTrack, this.mic);

    const dc = pc.createDataChannel("oai-events");
    this.dc = dc;
    dc.onmessage = (m) => this.handleMessage(m);
    dc.onclose = () => {
      this.emitConnection();
      if (!this.closed && this.status === "connected") {
        this.fatal("connection-dropped", "The connection to the character was lost.");
      }
    };
    const dcOpen = new Promise<void>((resolve) => {
      dc.onopen = () => {
        this.emitConnection();
        resolve();
      };
    });

    phase("peerSetup");

    // 4. SDP offer/answer with the ephemeral secret, straight to OpenAI.
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    phase("createOffer");
    if (this.closed) return;
    let sdpRes: Response;
    try {
      sdpRes = await fetch(CALLS_URL, {
        method: "POST",
        body: offer.sdp,
        headers: { Authorization: `Bearer ${secret.clientSecret}`, "Content-Type": "application/sdp" },
      });
    } catch (err) {
      throw this.fail("sdp-failed", "Could not reach OpenAI to set up the call.", err);
    }
    if (!sdpRes.ok) {
      const text = await sdpRes.text().catch(() => "");
      throw this.fail("sdp-failed", `OpenAI rejected the call setup (${sdpRes.status}).`, text.slice(0, 300));
    }
    this.callId = sdpRes.headers.get("Location")?.split("/").pop() ?? null;
    const answerSdp = await sdpRes.text();
    phase("sdpExchange");
    if (this.closed) return;
    await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
    this.emitConnection();

    // 5. Wait for the data channel.
    await withTimeout(dcOpen, CONNECT_TIMEOUT_MS, () =>
      this.fail("connect-timeout", "Timed out while connecting to the character.")
    );
    phase("iceAndDataChannel");
    if (this.closed) return;

    // 6. Send the session configuration and wait for the acknowledgement (best effort).
    //    The same config was already embedded in the client secret server-side; this
    //    is belt and braces and mirrors the SDK.
    const acked = new Promise<void>((resolve) => {
      this.sessionUpdatedResolve = resolve;
    });
    this.send({ type: "session.update", session: secret.sessionConfig });
    await Promise.race([acked, sleep(SESSION_ACK_TIMEOUT_MS)]);
    phase("sessionAck");
    this.sessionUpdatedResolve = null;
    if (this.closed) return;
    this.setStatus("connected");

    // 7. Register the call id so the server can force a hangup at the cap.
    if (this.callId) {
      void fetch("/api/realtime/session", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId: this.callId }),
      }).catch(() => {});
    }
  }

  /** Ask the character to speak first. */
  requestOpening(openingLine: string) {
    this.send({
      type: "response.create",
      response: {
        instructions: `The call has just connected. Speak first: say this opening line naturally, in character, and then stop and wait for the other person to reply: "${openingLine}"`,
      },
    });
  }

  /** Send a client event over the data channel. Returns false if not open. */
  send(event: Record<string, unknown>): boolean {
    if (!this.dc || this.dc.readyState !== "open") return false;
    this.dc.send(JSON.stringify(event));
    this.opts.onClientEvent?.(event, performance.now());
    return true;
  }

  /** Explicitly cut the character off (used by the debug panel). */
  interrupt() {
    if (this.assistantSpeaking) this.send({ type: "output_audio_buffer.clear" });
    if (this.responseInProgress) this.send({ type: "response.cancel" });
  }

  async getStats(): Promise<WebRtcByteStats | null> {
    if (!this.pc) return null;
    let report: RTCStatsReport;
    try {
      report = await this.pc.getStats();
    } catch {
      return null;
    }
    const out: WebRtcByteStats = {
      at: performance.now(),
      audioBytesReceived: 0,
      audioBytesSent: 0,
      audioPacketsReceived: 0,
      audioPacketsLost: 0,
      jitterMs: 0,
      dataChannelBytesReceived: 0,
      dataChannelBytesSent: 0,
      dataChannelMessagesReceived: 0,
      transportBytesReceived: 0,
      transportBytesSent: 0,
      rttMs: null,
    };
    let transportSeen = false;
    let pairBytesIn = 0;
    let pairBytesOut = 0;
    report.forEach((s: Record<string, unknown>) => {
      const type = s.type as string;
      if (type === "inbound-rtp" && s.kind === "audio") {
        out.audioBytesReceived += num(s.bytesReceived);
        out.audioPacketsReceived += num(s.packetsReceived);
        out.audioPacketsLost += num(s.packetsLost);
        out.jitterMs = num(s.jitter) * 1000;
      } else if (type === "outbound-rtp" && s.kind === "audio") {
        out.audioBytesSent += num(s.bytesSent);
      } else if (type === "data-channel") {
        out.dataChannelBytesReceived += num(s.bytesReceived);
        out.dataChannelBytesSent += num(s.bytesSent);
        out.dataChannelMessagesReceived += num(s.messagesReceived);
      } else if (type === "transport") {
        if (s.bytesReceived !== undefined || s.bytesSent !== undefined) {
          transportSeen = true;
          out.transportBytesReceived += num(s.bytesReceived);
          out.transportBytesSent += num(s.bytesSent);
        }
      } else if (type === "candidate-pair" && (s.nominated || s.selected) && s.state === "succeeded") {
        pairBytesIn += num(s.bytesReceived);
        pairBytesOut += num(s.bytesSent);
        if (s.currentRoundTripTime !== undefined) out.rttMs = num(s.currentRoundTripTime) * 1000;
      }
    });
    if (!transportSeen) {
      out.transportBytesReceived = pairBytesIn;
      out.transportBytesSent = pairBytesOut;
    }
    return out;
  }

  close(reason: CloseReason) {
    if (this.closed) return;
    this.closed = true;
    if (this.disconnectTimer) clearTimeout(this.disconnectTimer);
    const callId = this.callId;
    // Ask the server to hang up FIRST: closing the peer connection ends the call on
    // OpenAI's side anyway, so a hangup sent afterwards just 404s. Sending it first
    // means the call is also torn down if our teardown below fails or the tab is killed.
    if (callId) {
      void fetch("/api/realtime/session", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId }),
        keepalive: true,
      }).catch(() => {});
    }
    try {
      this.dc?.close();
    } catch {}
    try {
      this.pc?.getSenders().forEach((s) => s.track?.stop());
      this.pc?.close();
    } catch {}
    // Release the microphone. Never leave it open.
    this.mic?.getTracks().forEach((t) => t.stop());
    this.mic = null;
    this.opts.audioElement.srcObject = null;
    this.setStatus(reason === "failure" ? "failed" : "closed");
    this.opts.onClosed(reason);
  }

  // ---------------------------------------------------------------------------

  private handleMessage(m: MessageEvent) {
    const receivedAt = performance.now();
    let ev: RealtimeServerEvent;
    try {
      ev = JSON.parse(m.data as string) as RealtimeServerEvent;
    } catch {
      return;
    }
    switch (ev.type) {
      case "session.updated":
        this.sessionUpdatedResolve?.();
        break;
      case "response.created":
        this.responseInProgress = true;
        break;
      case "response.done":
        this.responseInProgress = false;
        break;
      case "output_audio_buffer.started":
        this.assistantSpeaking = true;
        break;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        this.assistantSpeaking = false;
        break;
      case "input_audio_buffer.speech_started":
        // Barge-in. With interrupt_response=true the server cancels generation on its
        // own; additionally clearing the output buffer cuts audio the server has already
        // queued, which is what makes the interruption feel instant (and mirrors the SDK).
        if (this.assistantSpeaking) this.send({ type: "output_audio_buffer.clear" });
        break;
    }
    this.opts.onServerEvent(ev, receivedAt);
  }

  private handlePeerState() {
    const pc = this.pc;
    if (!pc || this.closed) return;
    this.emitConnection();
    const cs = pc.connectionState;
    const ice = pc.iceConnectionState;
    if (cs === "failed" || ice === "failed") {
      if (this.status === "connecting") this.fatal("connection-failed", "Could not establish a media connection (ICE failed).");
      else this.fatal("connection-dropped", "The media connection failed.");
      return;
    }
    if (cs === "disconnected" || ice === "disconnected") {
      // 'disconnected' can be transient; give it a grace period before calling it dead.
      if (!this.disconnectTimer) {
        this.disconnectTimer = setTimeout(() => {
          this.disconnectTimer = null;
          if (this.closed) return;
          const still = this.pc?.connectionState;
          if (still === "disconnected" || still === "failed" || still === "closed") {
            this.fatal("connection-dropped", "The connection dropped and did not recover.");
          }
        }, DISCONNECT_GRACE_MS);
      }
    } else if (cs === "connected" && this.disconnectTimer) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
  }

  private fatal(code: RealtimeFailureCode, message: string) {
    if (this.closed) return;
    this.opts.onFailure(new RealtimeFailure(code, message));
  }

  private fail(code: RealtimeFailureCode, message: string, detail?: unknown): RealtimeFailure {
    return new RealtimeFailure(code, message, detail);
  }

  private setStatus(s: ConnectionStatus) {
    this.status = s;
    this.emitConnection();
  }

  private emitConnection() {
    this.opts.onConnection(this.snapshot());
  }
}

// ---------------------------------------------------------------------------

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function sleep(ms: number) {
  return new Promise<void>((r) => setTimeout(r, ms));
}

function withTimeout<T>(p: Promise<T>, ms: number, makeError: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(makeError()), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

function safeString(v: unknown): string {
  try {
    return JSON.stringify(v).slice(0, 300);
  } catch {
    return String(v);
  }
}
