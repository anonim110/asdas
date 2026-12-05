import { create } from 'zustand';
import { api } from '../lib/api';
import { getSocket } from '../lib/socket';
import { useDevices } from './devices';
import { useAuth } from './auth';
import { startRingtone, stopRingtone } from '../lib/ringtone';
import { mediaErrorDetails, requestUserMedia } from '../lib/mediaAccess';
import { showNativeNotification } from '../lib/notify';
import { t } from '../lib/i18n';
import type { MediaAccessKind } from '../lib/desktop';

export type CallType = 'audio' | 'video';
export type CallQuality = 'good' | 'fair' | 'poor';
type CallStatus = 'idle' | 'outgoing' | 'incoming' | 'connecting' | 'active' | 'ended';

export interface CallPeer {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  verified?: boolean;
}

interface CallState {
  status: CallStatus;
  peer: CallPeer | null;
  callType: CallType;
  localStream: MediaStream | null;
  /** One persistent stream per call; tracks are added as they arrive. */
  remoteStream: MediaStream | null;
  /** Bumped whenever the remote stream gains a track (forces re-binding). */
  remoteTrackVersion: number;
  micEnabled: boolean;
  camEnabled: boolean;
  screenSharing: boolean;
  remoteMicOn: boolean;
  remoteCamOn: boolean;
  remoteScreenSharing: boolean;
  /** Epoch ms when media first connected (drives the call timer). */
  connectedAt: number | null;
  /** Media dropped and we are trying to recover it. */
  reconnecting: boolean;
  quality: CallQuality | null;
  error: string | null;
  mediaSettingsKind: MediaAccessKind | null;
  initialized: boolean;

  init: () => void;
  startCall: (peer: CallPeer, callType: CallType) => Promise<void>;
  accept: () => Promise<void>;
  reject: () => void;
  hangup: () => void;
  toggleMic: () => void;
  toggleCam: () => Promise<void>;
  shareScreen: () => Promise<void>;
  stopScreenShare: () => Promise<void>;
  switchMic: (deviceId: string) => Promise<void>;
}

// ── ICE servers ─────────────────────────────────────────────────────────────
// The server hands out STUN + (when configured) TURN credentials. TURN is what
// makes calls work between phones / office networks / symmetric NATs; with STUN
// alone roughly one call in five simply never connects.
const FALLBACK_STUN: RTCIceServer = {
  urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'],
};
const ICE_CACHE_MS = 20 * 60_000;
let iceCache: { servers: RTCIceServer[]; at: number } | null = null;

function envIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [FALLBACK_STUN];
  const turnUrls = import.meta.env.VITE_TURN_URL?.split(',')
    .map((url: string) => url.trim())
    .filter(Boolean);
  if (turnUrls?.length) {
    servers.push({
      urls: turnUrls,
      username: import.meta.env.VITE_TURN_USERNAME || undefined,
      credential: import.meta.env.VITE_TURN_CREDENTIAL || undefined,
    });
  }
  return servers;
}

async function loadIceServers(): Promise<RTCIceServer[]> {
  if (iceCache && Date.now() - iceCache.at < ICE_CACHE_MS) return iceCache.servers;
  try {
    const res = await Promise.race([
      api.get<{ iceServers: RTCIceServer[] }>('/calls/ice'),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('ice timeout')), 3500)),
    ]);
    const servers = res.data.iceServers;
    if (Array.isArray(servers) && servers.length) {
      iceCache = { servers, at: Date.now() };
      return servers;
    }
  } catch {
    /* fall back to the build-time configuration below */
  }
  return envIceServers();
}

// ── Module-scoped, non-reactive call internals ──────────────────────────────
let pc: RTCPeerConnection | null = null;
let peerId: string | null = null; // the other user's id, for signalling
let remoteMedia: MediaStream | null = null;
let pendingCandidates: RTCIceCandidateInit[] = [];
let boundSocket: ReturnType<typeof getSocket> = null;
let ringTimeout: ReturnType<typeof setTimeout> | null = null;
let connectTimeout: ReturnType<typeof setTimeout> | null = null;
let lostTimer: ReturnType<typeof setTimeout> | null = null;
let restartTimer: ReturnType<typeof setTimeout> | null = null;
let statsTimer: ReturnType<typeof setInterval> | null = null;
let endedTimer: ReturnType<typeof setTimeout> | null = null;
// Incremented whenever a call starts or ends. Any async step that resumes
// after an `await` compares its token and bails out if the call it belonged to
// is already gone — this is what prevents "ghost" calls (hang up while the
// microphone prompt is open, caller cancels while we are still answering…).
let attempt = 0;
// "Perfect negotiation" state (see MDN): avoids glare when both sides change
// tracks at the same moment.
let makingOffer = false;
let ignoreOffer = false;
let negotiationReady = false;
let everConnected = false;
let restartAttempts = 0;
let signalChain: Promise<void> = Promise.resolve();
let prevStats: { packets: number; lost: number } | null = null;
let wakeLock: { release: () => Promise<void> } | null = null;
// While screen-sharing, the camera track is parked so it can be restored.
let cameraTrack: MediaStreamTrack | null = null;
let cameraWasEnabled = true;
let titleTimer: ReturnType<typeof setInterval> | null = null;
let originalTitle: string | null = null;
let globalHooksBound = false;

const RING_TIMEOUT_MS = 45_000;
const CONNECT_TIMEOUT_MS = 25_000;
const LOST_AFTER_MS = 15_000;

function socket() {
  return getSocket();
}

function signal(data: unknown) {
  if (peerId) socket()?.emit('call:signal', { toUserId: peerId, data });
}

// Deterministic, symmetric roles: the peer with the smaller user id is "polite"
// and yields on collisions; the other ignores the colliding offer.
function isPolite(): boolean {
  const myId = useAuth.getState().user?.id ?? '';
  return !!peerId && myId < peerId;
}

// Sets the local description the modern way (the browser picks offer/answer
// from the signalling state), with a fallback for older engines.
async function describeLocal(conn: RTCPeerConnection, options?: RTCOfferOptions) {
  try {
    if (options) throw new Error('explicit offer requested');
    await conn.setLocalDescription();
  } catch {
    if (conn.signalingState === 'have-remote-offer') {
      await conn.setLocalDescription(await conn.createAnswer());
    } else {
      await conn.setLocalDescription(await conn.createOffer(options));
    }
  }
}

const AUDIO_BASE: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

function audioConstraints(micId: string | null): MediaTrackConstraints {
  return micId ? { ...AUDIO_BASE, deviceId: { exact: micId } } : AUDIO_BASE;
}

function videoConstraints(camId: string | null): MediaTrackConstraints {
  return {
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 30, max: 30 },
    ...(camId ? { deviceId: { exact: camId } } : {}),
  };
}

async function getLocalMedia(type: CallType): Promise<MediaStream> {
  const { micId, camId } = useDevices.getState();
  const wantVideo = type === 'video';
  try {
    return await requestUserMedia({
      audio: audioConstraints(micId),
      video: wantVideo ? videoConstraints(camId) : false,
    });
  } catch (err) {
    // A previously-saved mic/camera may be unplugged; retry with the default
    // devices so the call still works instead of failing outright.
    if (micId || camId) {
      return requestUserMedia({ audio: AUDIO_BASE, video: wantVideo ? videoConstraints(null) : false });
    }
    throw err;
  }
}

function stopStream(stream: MediaStream | null | undefined) {
  stream?.getTracks().forEach((track) => track.stop());
}

// Keeps the screen on during a call (mobile) — best effort.
async function acquireWakeLock() {
  try {
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (!wakeLock && nav.wakeLock) wakeLock = await nav.wakeLock.request('screen');
  } catch {
    /* not supported or denied */
  }
}

function releaseWakeLock() {
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

function startTitleAlert(name: string) {
  stopTitleAlert();
  originalTitle = document.title;
  let on = false;
  titleTimer = setInterval(() => {
    on = !on;
    document.title = on ? `📞 ${name}` : (originalTitle ?? 'Murmur');
  }, 1000);
}

function stopTitleAlert() {
  if (titleTimer) clearInterval(titleTimer);
  titleTimer = null;
  if (originalTitle !== null) document.title = originalTitle;
  originalTitle = null;
}

export const useCall = create<CallState>((set, get) => {
  function clearTimers() {
    for (const timer of [ringTimeout, connectTimeout, lostTimer, restartTimer, endedTimer]) {
      if (timer) clearTimeout(timer);
    }
    ringTimeout = connectTimeout = lostTimer = restartTimer = endedTimer = null;
    if (statsTimer) clearInterval(statsTimer);
    statsTimer = null;
  }

  const idleState = {
    status: 'idle' as CallStatus,
    peer: null,
    localStream: null,
    remoteStream: null,
    remoteTrackVersion: 0,
    micEnabled: true,
    camEnabled: true,
    screenSharing: false,
    remoteMicOn: true,
    remoteCamOn: true,
    remoteScreenSharing: false,
    connectedAt: null,
    reconnecting: false,
    quality: null,
    error: null,
    mediaSettingsKind: null,
  };

  // Tears down the peer connection + media and resets to idle (or to a short
  // "ended" screen carrying a message).
  function cleanup(message: string | null = null, mediaSettingsKind: MediaAccessKind | null = null) {
    attempt += 1;
    clearTimers();
    stopRingtone();
    stopTitleAlert();
    releaseWakeLock();
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      pc.onnegotiationneeded = null;
      try {
        pc.close();
      } catch {
        /* already closed */
      }
      pc = null;
    }
    stopStream(get().localStream);
    stopStream(remoteMedia);
    cameraTrack?.stop();
    cameraTrack = null;
    remoteMedia = null;
    makingOffer = false;
    ignoreOffer = false;
    negotiationReady = false;
    everConnected = false;
    restartAttempts = 0;
    prevStats = null;
    signalChain = Promise.resolve();
    peerId = null;
    pendingCandidates = [];

    const peer = get().peer;
    if (message && peer) {
      set({ ...idleState, status: 'ended', peer, error: message, mediaSettingsKind });
      endedTimer = setTimeout(
        () => {
          endedTimer = null;
          if (get().status === 'ended') set({ ...idleState });
        },
        mediaSettingsKind ? 10_000 : 2600,
      );
      return;
    }
    set({ ...idleState });
  }

  // Ends the call from OUR side: tells the server/peer first, then tears down.
  function endLocally(message: string | null) {
    if (peerId) socket()?.emit('call:end', { toUserId: peerId });
    cleanup(message);
  }

  function sendState() {
    const { micEnabled, camEnabled, screenSharing, localStream } = get();
    const hasVideo = Boolean(localStream?.getVideoTracks().length);
    signal({ kind: 'state', mic: micEnabled, cam: hasVideo && camEnabled && !screenSharing, screen: screenSharing });
  }

  async function flushCandidates(conn: RTCPeerConnection) {
    const queued = pendingCandidates;
    pendingCandidates = [];
    for (const candidate of queued) {
      await conn.addIceCandidate(candidate).catch(() => {});
    }
  }

  async function renegotiate(conn: RTCPeerConnection) {
    if (!negotiationReady || conn !== pc) return;
    try {
      makingOffer = true;
      await describeLocal(conn);
      if (conn === pc) signal(conn.localDescription);
    } catch {
      /* connectionstatechange surfaces real failures */
    } finally {
      makingOffer = false;
    }
  }

  function restartIce(conn: RTCPeerConnection) {
    try {
      if (typeof conn.restartIce === 'function') {
        conn.restartIce(); // fires negotiationneeded → renegotiate()
      } else {
        void (async () => {
          makingOffer = true;
          try {
            await describeLocal(conn, { iceRestart: true });
            signal(conn.localDescription);
          } finally {
            makingOffer = false;
          }
        })();
      }
    } catch {
      /* ignore */
    }
  }

  async function pollStats() {
    const conn = pc;
    if (!conn || conn.connectionState !== 'connected') return;
    try {
      const report = await conn.getStats();
      let rtt: number | null = null;
      let packets = 0;
      let lost = 0;
      report.forEach((raw) => {
        // getStats() entries are loosely typed dictionaries.
        const entry = raw as any; // eslint-disable-line @typescript-eslint/no-explicit-any
        if (
          entry.type === 'candidate-pair' &&
          (entry.nominated || entry.state === 'succeeded') &&
          typeof entry.currentRoundTripTime === 'number'
        ) {
          rtt = entry.currentRoundTripTime;
        }
        if (entry.type === 'inbound-rtp' && !entry.isRemote) {
          packets += entry.packetsReceived ?? 0;
          lost += Math.max(0, entry.packetsLost ?? 0);
        }
      });
      let lossRate = 0;
      if (prevStats) {
        const dPackets = packets - prevStats.packets;
        const dLost = lost - prevStats.lost;
        if (dPackets + dLost > 20) lossRate = dLost / (dPackets + dLost);
      }
      prevStats = { packets, lost };
      let quality: CallQuality = 'good';
      if ((rtt ?? 0) > 0.45 || lossRate > 0.1) quality = 'poor';
      else if ((rtt ?? 0) > 0.22 || lossRate > 0.04) quality = 'fair';
      if (get().quality !== quality) set({ quality });
    } catch {
      /* stats unavailable */
    }
  }

  function markConnected() {
    if (!pc) return;
    if (connectTimeout) clearTimeout(connectTimeout);
    connectTimeout = null;
    if (lostTimer) clearTimeout(lostTimer);
    lostTimer = null;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    everConnected = true;
    restartAttempts = 0;
    set({ status: 'active', reconnecting: false, connectedAt: get().connectedAt ?? Date.now() });
    if (!statsTimer) statsTimer = setInterval(() => void pollStats(), 3000);
    void acquireWakeLock();
    sendState();
  }

  function handleTroubledMedia(conn: RTCPeerConnection, hard: boolean) {
    if (!everConnected) {
      // Never got connected: the network (probably a strict NAT without a TURN
      // relay) refuses direct media. Fail fast with an honest message.
      if (hard) endLocally(t('callErrFailed'));
      return;
    }
    set({ reconnecting: true });
    if (!lostTimer) {
      lostTimer = setTimeout(() => {
        lostTimer = null;
        if (conn === pc && conn.connectionState !== 'connected') endLocally(t('callErrLost'));
      }, LOST_AFTER_MS);
    }
    if (hard && restartAttempts < 3) {
      restartAttempts += 1;
      restartIce(conn);
    } else if (!hard && !restartTimer) {
      // Brief "disconnected" blips often heal alone; nudge ICE if they don't.
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (conn === pc && conn.connectionState !== 'connected') restartIce(conn);
      }, 2500);
    }
  }

  // Builds the RTCPeerConnection, wiring ICE relay + remote track handling.
  function createPeer(localStream: MediaStream, iceServers: RTCIceServer[]) {
    const conn = new RTCPeerConnection({
      iceServers,
      iceCandidatePoolSize: 4,
      bundlePolicy: 'max-bundle',
    });
    remoteMedia = new MediaStream();
    localStream.getTracks().forEach((track) => conn.addTrack(track, localStream));
    set({ remoteStream: remoteMedia, remoteTrackVersion: 0 });

    conn.onicecandidate = (e) => {
      if (e.candidate && conn === pc) signal({ candidate: e.candidate.toJSON() });
    };
    conn.onnegotiationneeded = () => void renegotiate(conn);
    conn.ontrack = (e) => {
      if (conn !== pc || !remoteMedia) return;
      if (!remoteMedia.getTracks().includes(e.track)) remoteMedia.addTrack(e.track);
      const patch: Partial<CallState> = {
        remoteStream: remoteMedia,
        remoteTrackVersion: get().remoteTrackVersion + 1,
      };
      // If the other side turns their camera on mid-call, switch to video UI.
      if (e.track.kind === 'video') {
        patch.callType = 'video';
        patch.remoteCamOn = true;
      }
      set(patch);
    };
    conn.onconnectionstatechange = () => {
      if (conn !== pc) return;
      const state = conn.connectionState;
      if (state === 'connected') markConnected();
      else if (state === 'disconnected') handleTroubledMedia(conn, false);
      else if (state === 'failed') handleTroubledMedia(conn, true);
    };
    // Older engines only report iceConnectionState.
    conn.oniceconnectionstatechange = () => {
      if (conn !== pc || typeof conn.connectionState === 'string') return;
      const state = conn.iceConnectionState;
      if (state === 'connected' || state === 'completed') markConnected();
      else if (state === 'disconnected') handleTroubledMedia(conn, false);
      else if (state === 'failed') handleTroubledMedia(conn, true);
    };

    // If media never connects, give up with a clear message.
    connectTimeout = setTimeout(() => {
      connectTimeout = null;
      if (conn === pc && !everConnected) endLocally(t('callErrFailed'));
    }, CONNECT_TIMEOUT_MS);
    return conn;
  }

  async function handleSignal({ fromUserId, data }: { fromUserId: string; data: any }) {
    const conn = pc;
    if (!conn || fromUserId !== peerId || !data) return;

    // Lightweight in-call control message (mute / camera / share state).
    if (data.kind === 'state') {
      set({
        remoteMicOn: data.mic !== false,
        remoteCamOn: Boolean(data.cam),
        remoteScreenSharing: Boolean(data.screen),
      });
      return;
    }

    if (data.type === 'offer') {
      // Glare handling: if an offer arrives while we have our own pending
      // offer, the impolite peer ignores it and the polite peer rolls back.
      const collision = makingOffer || conn.signalingState !== 'stable';
      ignoreOffer = !isPolite() && collision;
      if (ignoreOffer) return;
      await conn.setRemoteDescription(data);
      await flushCandidates(conn);
      await describeLocal(conn);
      if (conn !== pc) return;
      signal(conn.localDescription);
      negotiationReady = true;
    } else if (data.type === 'answer') {
      // Ignore a stray/duplicate answer that doesn't match our state.
      if (conn.signalingState !== 'have-local-offer') return;
      await conn.setRemoteDescription(data);
      await flushCandidates(conn);
    } else if (data.candidate) {
      if (conn.remoteDescription) {
        await conn.addIceCandidate(data.candidate).catch(() => {
          /* candidates that belong to an ignored offer are expected to fail */
        });
      } else {
        pendingCandidates.push(data.candidate);
      }
    }
  }

  return {
    callType: 'audio',
    initialized: false,
    ...idleState,

    init: () => {
      const s = socket();
      if (!s) return; // socket connects after auth; CallOverlay retries on mount
      if (s === boundSocket) return;
      boundSocket = s;
      set({ initialized: true });
      void loadIceServers(); // warm the cache so the first call connects faster

      s.on('call:incoming', ({ fromUserId, caller, callType }: any) => {
        // The server already answers "busy" for us; this is a safety net.
        if (get().status !== 'idle' && get().status !== 'ended') return;
        if (endedTimer) clearTimeout(endedTimer);
        endedTimer = null;
        void loadIceServers();
        const peer: CallPeer = caller ?? { id: fromUserId, username: '', displayName: 'Caller', avatarUrl: null };
        peerId = fromUserId;
        set({
          ...idleState,
          status: 'incoming',
          peer,
          callType: callType === 'video' ? 'video' : 'audio',
          camEnabled: callType === 'video',
        });
        startRingtone('incoming');
        startTitleAlert(peer.displayName || t('callIncomingVoice'));
        void showNativeNotification({
          title: peer.displayName || peer.username || t('callIncomingVoice'),
          body: callType === 'video' ? t('callIncomingVideo') : t('callIncomingVoice'),
          icon: peer.avatarUrl,
          navigateTo: '/',
          tag: 'incoming-call',
        });
        const token = attempt;
        ringTimeout = setTimeout(() => {
          if (token !== attempt || get().status !== 'incoming') return;
          s.emit('call:reject', { toUserId: fromUserId, reason: 'timeout' });
          cleanup(t('callMissed'));
        }, RING_TIMEOUT_MS);
      });

      // Callee accepted → caller creates and sends the initial offer.
      s.on('call:accepted', async ({ fromUserId }: { fromUserId: string }) => {
        const conn = pc;
        if (fromUserId !== peerId || !conn || get().status !== 'outgoing') return;
        if (ringTimeout) clearTimeout(ringTimeout);
        ringTimeout = null;
        stopRingtone();
        set({ status: 'connecting' });
        try {
          makingOffer = true;
          await conn.setLocalDescription(await conn.createOffer());
          if (conn === pc) signal(conn.localDescription);
        } catch {
          if (conn === pc) endLocally(t('callErrFailed'));
        } finally {
          makingOffer = false;
          negotiationReady = true;
        }
      });

      s.on('call:signal', (message: { fromUserId: string; data: unknown }) => {
        // Handled strictly in arrival order: an ICE candidate must never be
        // applied while the offer that precedes it is still being processed.
        signalChain = signalChain
          .then(() => handleSignal(message as { fromUserId: string; data: any }))
          .catch(() => {
            /* malformed / out-of-order signalling is ignored */
          });
      });

      s.on('call:canceled', ({ fromUserId }: { fromUserId: string }) => {
        if (fromUserId !== peerId) return;
        cleanup(get().status === 'incoming' ? t('callMissed') : null);
      });
      s.on('call:ended', ({ fromUserId, reason }: { fromUserId: string; reason?: string }) => {
        if (fromUserId !== peerId) return;
        cleanup(reason === 'disconnected' ? t('callErrLost') : null);
      });
      s.on('call:rejected', ({ fromUserId, reason }: { fromUserId: string; reason?: string }) => {
        if (fromUserId !== peerId) return;
        const messages: Record<string, Parameters<typeof t>[0]> = {
          declined: 'callErrDeclined',
          timeout: 'callErrNoAnswer',
          unavailable: 'callErrUnavailable',
          offline: 'callErrOffline',
          'self-busy': 'callErrSelfBusy',
          'rate-limited': 'callErrRateLimited',
        };
        cleanup(t(messages[reason ?? 'declined'] ?? 'callErrDeclined'));
      });
      s.on('call:busy', ({ fromUserId }: { fromUserId: string }) => {
        if (fromUserId !== peerId) return;
        cleanup(t('callErrBusy'));
      });
      s.on('call:answered-elsewhere', ({ fromUserId }: { fromUserId: string }) => {
        if (fromUserId === peerId && get().status === 'incoming') cleanup();
      });

      // After a signalling reconnect, tell the server our media is still up so
      // renegotiation (camera / screen share) keeps being relayed.
      s.on('connect', () => {
        if (get().status === 'active' && peerId) s.emit('call:resume', { toUserId: peerId });
      });

      if (!globalHooksBound) {
        globalHooksBound = true;
        // Closing the tab must not leave the other person in a dead call.
        window.addEventListener('pagehide', () => {
          if (get().status !== 'idle' && get().status !== 'ended' && peerId) {
            socket()?.emit('call:end', { toUserId: peerId });
          }
        });
        useAuth.subscribe((state) => {
          if (!state.user && get().status !== 'idle') cleanup();
        });
      }
    },

    startCall: async (peer, callType) => {
      // A finished call's "ended" banner must not block the next call.
      if (get().status !== 'idle' && get().status !== 'ended') return;
      if (endedTimer) clearTimeout(endedTimer);
      endedTimer = null;
      const token = ++attempt;
      peerId = peer.id;
      set({ ...idleState, status: 'connecting', peer, callType, error: null, camEnabled: callType === 'video' });
      try {
        const [localStream, iceServers] = await Promise.all([getLocalMedia(callType), loadIceServers()]);
        if (token !== attempt) {
          // Cancelled while the permission prompt was open.
          stopStream(localStream);
          return;
        }
        pc = createPeer(localStream, iceServers);
        set({ status: 'outgoing', localStream, micEnabled: true, camEnabled: callType === 'video' });
        socket()?.emit('call:invite', { toUserId: peer.id, callType });
        startRingtone('outgoing');
        ringTimeout = setTimeout(() => {
          if (token !== attempt) return;
          socket()?.emit('call:cancel', { toUserId: peer.id });
          cleanup(t('callErrNoAnswer'));
        }, RING_TIMEOUT_MS);
      } catch (error) {
        if (token !== attempt) return;
        const details = mediaErrorDetails(error);
        cleanup(details.message, details.settingsKind);
      }
    },

    accept: async () => {
      if (get().status !== 'incoming') return;
      const token = ++attempt;
      if (ringTimeout) clearTimeout(ringTimeout);
      ringTimeout = null;
      stopRingtone();
      stopTitleAlert();
      // Flip the status right away so a double-click can't answer twice.
      set({ status: 'connecting', error: null });
      const callType = get().callType;
      try {
        const [localStream, iceServers] = await Promise.all([getLocalMedia(callType), loadIceServers()]);
        if (token !== attempt) {
          stopStream(localStream);
          return;
        }
        pc = createPeer(localStream, iceServers);
        set({ localStream, micEnabled: true, camEnabled: callType === 'video' });
        socket()?.emit('call:accept', { toUserId: peerId });
      } catch (error) {
        if (token !== attempt) return;
        socket()?.emit('call:reject', { toUserId: peerId });
        const details = mediaErrorDetails(error);
        cleanup(details.message, details.settingsKind);
      }
    },

    reject: () => {
      if (peerId) socket()?.emit('call:reject', { toUserId: peerId });
      cleanup();
    },

    hangup: () => {
      const { status } = get();
      if (peerId) {
        // An un-answered outgoing call is a cancel; otherwise it's an end.
        socket()?.emit(status === 'outgoing' ? 'call:cancel' : 'call:end', { toUserId: peerId });
      }
      cleanup();
    },

    toggleMic: () => {
      const stream = get().localStream;
      if (!stream) return;
      const next = !get().micEnabled;
      stream.getAudioTracks().forEach((track) => (track.enabled = next));
      set({ micEnabled: next });
      sendState();
    },

    toggleCam: async () => {
      const stream = get().localStream;
      if (!stream || get().screenSharing) return;

      // If we already have a camera track (video call), just flip it on/off.
      const videoTracks = stream.getVideoTracks();
      if (videoTracks.length > 0) {
        const next = !get().camEnabled;
        videoTracks.forEach((track) => (track.enabled = next));
        set({ camEnabled: next });
        sendState();
        return;
      }

      // Otherwise this is a voice call: acquire the camera and add it to the
      // connection. Adding a track fires `negotiationneeded`, which sends the
      // renegotiation offer for us.
      const conn = pc;
      if (!conn || get().status !== 'active') return;
      const token = attempt;
      try {
        const { camId } = useDevices.getState();
        let cam: MediaStream;
        try {
          cam = await requestUserMedia({ video: videoConstraints(camId) });
        } catch {
          // Saved camera unavailable → fall back to the default camera.
          cam = await requestUserMedia({ video: videoConstraints(null) });
        }
        if (token !== attempt || conn !== pc) {
          stopStream(cam);
          return;
        }
        const track = cam.getVideoTracks()[0];
        if (!track) return;
        stream.addTrack(track);
        conn.addTrack(track, stream);
        set({ localStream: stream, callType: 'video', camEnabled: true });
        sendState();
      } catch (error) {
        const details = mediaErrorDetails(error);
        set({ error: details.message, mediaSettingsKind: details.settingsKind });
        setTimeout(
          () => {
            if (get().error === details.message) set({ error: null, mediaSettingsKind: null });
          },
          details.settingsKind ? 10_000 : 3000,
        );
      }
    },

    // Share this screen with the other side. Replaces the outgoing camera video
    // (or adds a video track on a voice call, which renegotiates by itself).
    shareScreen: async () => {
      const conn = pc;
      if (!conn || get().status !== 'active' || get().screenSharing) return;
      if (!navigator.mediaDevices?.getDisplayMedia) return;
      const token = attempt;
      let display: MediaStream;
      try {
        display = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 30, max: 30 } },
          audio: false,
        });
      } catch {
        return; // user cancelled the picker
      }
      const screenTrack = display.getVideoTracks()[0];
      if (!screenTrack || token !== attempt || conn !== pc) {
        stopStream(display);
        return;
      }
      // Tell the encoder this is text/UI content: sharpness over frame rate.
      try {
        screenTrack.contentHint = 'detail';
      } catch {
        /* optional */
      }

      const stream = get().localStream;
      const sender = conn.getSenders().find((snd) => snd.track?.kind === 'video');
      if (sender && stream) {
        // Park the camera track so it can be restored when sharing stops.
        cameraTrack = sender.track;
        cameraWasEnabled = get().camEnabled;
        await sender.replaceTrack(screenTrack);
        stream.getVideoTracks().forEach((track) => stream.removeTrack(track));
        stream.addTrack(screenTrack);
        set({ localStream: stream, screenSharing: true, callType: 'video', camEnabled: true });
      } else if (stream) {
        cameraTrack = null;
        stream.addTrack(screenTrack);
        conn.addTrack(screenTrack, stream);
        set({ localStream: stream, screenSharing: true, callType: 'video', camEnabled: true });
      }
      sendState();

      // The browser's own "Stop sharing" control ends the track.
      screenTrack.onended = () => {
        void get().stopScreenShare();
      };
    },

    stopScreenShare: async () => {
      const conn = pc;
      if (!conn || !get().screenSharing) return;
      const stream = get().localStream;
      const sender = conn.getSenders().find((snd) => snd.track?.kind === 'video');
      const screenTrack = sender?.track ?? null;

      if (cameraTrack && cameraTrack.readyState === 'live' && sender && stream) {
        // Restore the camera in place — no renegotiation needed.
        await sender.replaceTrack(cameraTrack);
        if (screenTrack) stream.removeTrack(screenTrack);
        cameraTrack.enabled = cameraWasEnabled;
        stream.addTrack(cameraTrack);
        screenTrack?.stop();
        set({ localStream: stream, screenSharing: false, callType: 'video', camEnabled: cameraWasEnabled });
      } else if (sender && stream) {
        // Voice call: drop the shared video track; removing the sender fires
        // `negotiationneeded` so the other side learns about it.
        screenTrack?.stop();
        if (screenTrack) stream.removeTrack(screenTrack);
        try {
          conn.removeTrack(sender);
        } catch {
          /* sender already gone */
        }
        set({ localStream: stream, screenSharing: false, callType: 'audio', camEnabled: false });
      } else {
        set({ screenSharing: false });
      }
      cameraTrack = null;
      sendState();
    },

    // Live-switch the microphone mid-call (and remember the choice).
    switchMic: async (deviceId) => {
      useDevices.getState().setMic(deviceId);
      const { localStream, status } = get();
      const conn = pc;
      if (!conn || !localStream || status === 'idle') return;
      try {
        const fresh = await requestUserMedia({ audio: audioConstraints(deviceId) });
        const newTrack = fresh.getAudioTracks()[0];
        if (!newTrack || conn !== pc) {
          stopStream(fresh);
          return;
        }
        newTrack.enabled = get().micEnabled;
        const sender = conn.getSenders().find((snd) => snd.track?.kind === 'audio');
        await sender?.replaceTrack(newTrack);
        // Swap the track inside the local stream too.
        localStream.getAudioTracks().forEach((track) => {
          localStream.removeTrack(track);
          track.stop();
        });
        localStream.addTrack(newTrack);
        set({ localStream, remoteTrackVersion: get().remoteTrackVersion });
      } catch {
        /* keep the existing track on failure */
      }
    },
  };
});
