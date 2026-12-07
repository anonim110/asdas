import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { Mic, MicOff, MonitorUp, Phone, PhoneOff, ScreenShare, ScreenShareOff, Video, VideoOff, Volume2 } from 'lucide-react';
import { useCall } from '../store/call';
import type { CallPeer, CallQuality, CallType } from '../store/call';
import { useDevices } from '../store/devices';
import { openMediaSettings } from '../lib/mediaAccess';
import { useAudioLevel } from '../lib/audioLevel';
import { useT } from '../lib/i18n';

type Corner = 'tl' | 'tr' | 'bl' | 'br';
const EXIT_MS = 220;

// Rounded call-control button with a caption underneath (mobile-call style).
function ControlButton({
  onClick,
  label,
  caption,
  tone = 'default',
  glass,
  children,
}: {
  onClick: () => void;
  label: string;
  caption?: string;
  tone?: 'default' | 'toggled' | 'danger' | 'accept';
  /** SF Symbol for the native iOS glass button. */
  glass?: string;
  children: ReactNode;
}) {
  const look = {
    default: 'bg-white/10 text-white ring-1 ring-white/15 hover:bg-white/20',
    toggled: 'bg-stone-100 text-stone-950 hover:bg-white',
    danger: 'bg-brand text-white shadow-[0_10px_30px_-10px_rgba(196,67,54,0.9)] hover:bg-brand-hover',
    accept: 'bg-emerald-600 text-white shadow-[0_10px_30px_-10px_rgba(5,150,105,0.9)] hover:bg-emerald-500',
  }[tone];
  const size = tone === 'danger' || tone === 'accept' ? 'h-16 w-16' : 'h-14 w-14';
  return (
    <div className="flex w-[4.5rem] flex-col items-center gap-1.5">
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        title={label}
        data-glass={glass}
        data-glass-tint={tone === 'default' ? 'dark' : tone}
        data-glass-size={tone === 'danger' || tone === 'accept' ? 24 : 20}
        className={`flex ${size} items-center justify-center rounded-full transition-all duration-200 ease-out hover:-translate-y-0.5 active:scale-90 ${look}`}
      >
        {children}
      </button>
      {caption && <span className="text-[11px] font-semibold leading-none text-white/70">{caption}</span>}
    </div>
  );
}

// Large avatar for the call screen: the photo, or a big initial on a warm
// gradient when the person has none.
function CallAvatar({ peer }: { peer: CallPeer }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [peer.avatarUrl]);
  const initial = (peer.displayName || peer.username || '?').trim().charAt(0).toUpperCase();
  const size = 'h-32 w-32 sm:h-36 sm:w-36';
  if (peer.avatarUrl && !failed) {
    return (
      <img
        src={peer.avatarUrl}
        alt=""
        draggable={false}
        onError={() => setFailed(true)}
        className={`${size} rounded-full bg-stone-800 object-cover`}
      />
    );
  }
  return (
    <div
      aria-hidden="true"
      className={`${size} flex select-none items-center justify-center rounded-full bg-gradient-to-br from-brand to-[#6f2620] text-6xl font-black text-white sm:text-7xl`}
    >
      {initial}
    </div>
  );
}

// Three bars that read as a signal-strength meter.
function QualityBadge({ quality, label }: { quality: CallQuality; label: string }) {
  const level = quality === 'good' ? 3 : quality === 'fair' ? 2 : 1;
  const color = quality === 'good' ? 'bg-emerald-400' : quality === 'fair' ? 'bg-amber-400' : 'bg-rose-400';
  return (
    <span
      className="inline-flex items-end gap-0.5 rounded-full bg-white/10 px-2 py-1.5 ring-1 ring-white/10"
      title={label}
      aria-label={label}
    >
      {[1, 2, 3].map((bar) => (
        <span
          key={bar}
          className={`w-1 rounded-sm transition-all duration-500 ${bar <= level ? color : 'bg-white/25'} ${
            quality === 'poor' && bar === 1 ? 'animate-status-blink' : ''
          }`}
          style={{ height: 4 + bar * 3 }}
        />
      ))}
    </span>
  );
}

// Keeps rendering for a moment after a call ends so it can fade out instead
// of vanishing, using a snapshot of what was on screen.
function useExitTransition<T>(active: boolean, snapshot: T) {
  const last = useRef(snapshot);
  const [leaving, setLeaving] = useState(false);
  const wasActive = useRef(false);

  if (active) last.current = snapshot;

  useEffect(() => {
    if (active) {
      wasActive.current = true;
      setLeaving(false);
      return;
    }
    if (!wasActive.current) return;
    wasActive.current = false;
    setLeaving(true);
    const timer = setTimeout(() => setLeaving(false), EXIT_MS);
    return () => clearTimeout(timer);
  }, [active]);

  return { render: active || leaving, leaving: !active && leaving, snapshot: last.current };
}

// True once the pointer has been still for `ms` (used to auto-hide controls).
function useIdle(ms: number, enabled: boolean) {
  const [idle, setIdle] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const poke = useCallback(() => {
    setIdle(false);
    if (timer.current) clearTimeout(timer.current);
    if (enabled) timer.current = setTimeout(() => setIdle(true), ms);
  }, [ms, enabled]);

  useEffect(() => {
    poke();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [poke]);

  return { idle: enabled && idle, poke };
}

interface Snapshot {
  peer: CallPeer;
  callType: CallType;
}

export function CallOverlay() {
  const t = useT();
  const {
    status,
    peer,
    callType,
    localStream,
    remoteStream,
    remoteTrackVersion,
    micEnabled,
    camEnabled,
    screenSharing,
    remoteMicOn,
    remoteCamOn,
    remoteScreenSharing,
    connectedAt,
    reconnecting,
    quality,
    error,
    mediaSettingsKind,
    init,
    accept,
    reject,
    hangup,
    toggleMic,
    toggleCam,
    shareScreen,
    stopScreenShare,
    switchMic,
  } = useCall();

  const { mics, micId, refresh } = useDevices();
  const [now, setNow] = useState(() => Date.now());
  const [corner, setCorner] = useState<Corner>('tr');
  const [soundBlocked, setSoundBlocked] = useState(false);

  const active = status !== 'idle' && !!peer;
  const { render, leaving, snapshot } = useExitTransition<Snapshot | null>(
    active,
    peer ? { peer, callType } : null,
  );

  const remoteAudioRef = useRef<HTMLAudioElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteRingRef = useRef<HTMLDivElement>(null);
  const localDotRef = useRef<HTMLSpanElement>(null);

  // Attach the socket signalling listeners once the socket is ready.
  useEffect(() => {
    init();
    if (useCall.getState().initialized) return;
    const timer = setInterval(() => {
      init();
      if (useCall.getState().initialized) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [init]);

  // Populate the device list (for the in-call mic picker) once connected —
  // without opening a second capture stream while the call is live.
  useEffect(() => {
    if (status === 'active') refresh(true);
  }, [status, refresh]);

  // Call duration timer, derived from when media first connected.
  useEffect(() => {
    if (status !== 'active') return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [status]);

  const isVideoCall = callType === 'video' || screenSharing || remoteScreenSharing;
  const showVideoStage = isVideoCall && (status === 'active' || status === 'connecting');
  const showRemoteVideo = showVideoStage && (remoteCamOn || remoteScreenSharing);
  const showLocalPreview = showVideoStage && (camEnabled || screenSharing) && Boolean(localStream?.getVideoTracks().length);

  // Bind the remote stream: audio always (it carries the sound), video muted
  // so nothing plays twice.
  useEffect(() => {
    const audio = remoteAudioRef.current;
    if (audio) {
      if (audio.srcObject !== remoteStream) audio.srcObject = remoteStream;
      if (remoteStream) {
        audio
          .play()
          .then(() => setSoundBlocked(false))
          .catch(() => setSoundBlocked(true));
      }
    }
    const video = remoteVideoRef.current;
    if (video) {
      if (video.srcObject !== remoteStream) video.srcObject = remoteStream;
      if (remoteStream) video.play().catch(() => {});
    }
  }, [remoteStream, remoteTrackVersion, showRemoteVideo, render]);

  useEffect(() => {
    const video = localVideoRef.current;
    if (!video) return;
    if (video.srcObject !== localStream) video.srcObject = localStream;
    if (localStream) video.play().catch(() => {});
  }, [localStream, showLocalPreview, screenSharing, render]);

  // Speaking indicators (written straight to the DOM, no re-renders).
  useAudioLevel(remoteRingRef, status === 'active' ? remoteStream : null, remoteTrackVersion);
  useAudioLevel(localDotRef, status === 'active' && micEnabled ? localStream : null);

  const resumeSound = () => {
    remoteAudioRef.current?.play().then(() => setSoundBlocked(false)).catch(() => {});
  };

  // Keyboard shortcuts: M mute · V camera · S share · Enter answer · Esc decline.
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (status === 'incoming') {
        if (key === 'enter') void accept();
        else if (key === 'escape') reject();
        return;
      }
      if (status === 'ended') return;
      if (key === 'm') toggleMic();
      else if (key === 'v' && status === 'active') void toggleCam();
      else if (key === 's' && status === 'active') void (screenSharing ? stopScreenShare() : shareScreen());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, status, screenSharing, accept, reject, toggleMic, toggleCam, shareScreen, stopScreenShare]);

  // Controls fade away during a video call when nothing is happening.
  const { idle, poke } = useIdle(3500, showVideoStage && status === 'active');

  // Draggable picture-in-picture preview that snaps to the nearest corner.
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number } | null>(null);

  const onPipDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, moved: false };
  };
  const onPipMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const dx = event.clientX - drag.current.x;
    const dy = event.clientY - drag.current.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.current.moved = true;
    setDragOffset({ x: dx, y: dy });
  };
  const onPipUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const moved = drag.current.moved;
    drag.current = null;
    setDragOffset(null);
    if (!moved) return;
    const horizontal = event.clientX < window.innerWidth / 2 ? 'l' : 'r';
    const vertical = event.clientY < window.innerHeight / 2 ? 't' : 'b';
    setCorner(`${vertical}${horizontal}` as Corner);
  };

  const elapsed = connectedAt ? Math.max(0, Math.floor((now - connectedAt) / 1000)) : 0;
  const mmss = useMemo(() => {
    const h = Math.floor(elapsed / 3600);
    const m = Math.floor((elapsed % 3600) / 60);
    const s = elapsed % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }, [elapsed]);

  if (!render) return null;

  // While fading out, show the last known peer instead of nothing.
  const shownPeer = peer ?? snapshot?.peer;
  if (!shownPeer) return null;

  const canShareScreen =
    typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices && 'getDisplayMedia' in navigator.mediaDevices);
  const connecting = status === 'connecting' || status === 'outgoing';
  const ringing = status === 'incoming' || status === 'outgoing';

  const statusLabel =
    status === 'incoming'
      ? callType === 'video'
        ? t('callIncomingVideo')
        : t('callIncomingVoice')
      : status === 'outgoing'
        ? t('callRinging')
        : status === 'connecting'
          ? t('callConnecting')
          : status === 'ended' || leaving
            ? error || t('callEnded')
            : reconnecting
              ? t('callReconnecting')
              : screenSharing
                ? `${t('callSharingScreen')} · ${mmss}`
                : mmss;

  const pipPosition: Record<Corner, string> = {
    tl: 'left-4 top-20',
    tr: 'right-4 top-20',
    bl: 'bottom-36 left-4',
    br: 'bottom-36 right-4',
  };
  const pipStyle: CSSProperties = dragOffset
    ? { transform: `translate(${dragOffset.x}px, ${dragOffset.y}px) scale(1.04)`, transition: 'none' }
    : {};

  const peerName = shownPeer.displayName || shownPeer.username || 'Caller';
  const controlsHidden = idle && !leaving;

  return (
    <div
      className={`fixed inset-0 z-[100] flex flex-col overflow-hidden bg-[#0d0d0b] text-stone-100 ${
        leaving ? 'animate-call-out' : 'animate-call-in'
      }`}
      role="dialog"
      aria-modal="true"
      aria-label={`${callType === 'video' ? t('callVideo') : t('callVoice')} — ${peerName}`}
      onPointerMove={poke}
      onPointerDown={poke}
    >
      {/* Ambient backdrop: the caller's own avatar, blurred, plus a brand glow */}
      <div className="pointer-events-none absolute inset-0" aria-hidden="true">
        {shownPeer.avatarUrl && (
          <img
            src={shownPeer.avatarUrl}
            alt=""
            className="absolute inset-0 h-full w-full scale-125 object-cover opacity-25 blur-3xl"
          />
        )}
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_30%,rgba(196,67,54,0.28),transparent_60%)]" />
        <div className="absolute inset-0 bg-gradient-to-b from-black/30 via-transparent to-black/70" />
      </div>

      {/* Audio + video sinks. The <audio> carries the sound so it keeps playing
          whether or not any video is on screen; the <video> is muted. */}
      <audio ref={remoteAudioRef} autoPlay playsInline />
      <video
        ref={remoteVideoRef}
        autoPlay
        playsInline
        muted
        className={`absolute inset-0 h-full w-full bg-black transition-opacity duration-500 ${
          showRemoteVideo ? 'opacity-100' : 'opacity-0'
        } ${remoteScreenSharing ? 'object-contain' : 'object-cover'}`}
      />
      {showRemoteVideo && (
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/45 via-transparent to-black/55" />
      )}

      {/* Top bar */}
      <header className="relative z-10 flex items-start justify-between gap-3 px-5 pt-[max(1rem,env(safe-area-inset-top))]">
        <div className={`min-w-0 transition-opacity duration-300 ${showVideoStage ? 'animate-float-up' : 'opacity-0'}`}>
          {showVideoStage && (
            <>
              <h2 className="truncate text-lg font-extrabold drop-shadow">{peerName}</h2>
              <p className="mt-0.5 inline-flex items-center gap-1.5 text-sm font-semibold tabular-nums text-white/80">
                {screenSharing && <MonitorUp size={14} className="text-brand-soft" />}
                <span className={reconnecting ? 'animate-status-blink' : ''}>{statusLabel}</span>
              </p>
            </>
          )}
        </div>
        <div className="flex items-center gap-2">
          {status === 'active' && !remoteMicOn && (
            <span className="inline-flex items-center gap-1 rounded-full bg-black/40 px-2.5 py-1 text-xs font-bold text-white/90 ring-1 ring-white/10 backdrop-blur">
              <MicOff size={13} /> {t('callPeerMuted')}
            </span>
          )}
          {status === 'active' && quality && (
            <QualityBadge
              quality={quality}
              label={
                quality === 'good'
                  ? t('callQualityGood')
                  : quality === 'fair'
                    ? t('callQualityFair')
                    : t('callQualityPoor')
              }
            />
          )}
        </div>
      </header>

      {/* Centre stage: avatar with ripples while ringing and a "speaking" ring
          while talking. Hidden behind the picture when remote video is live. */}
      <main className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
        <div
          className={`flex flex-col items-center transition-all duration-500 ${
            showRemoteVideo ? 'pointer-events-none scale-90 opacity-0' : 'opacity-100'
          }`}
        >
          <div className="relative mb-7">
            {ringing &&
              [0, 0.85, 1.7].map((delay) => (
                <span
                  key={delay}
                  className="absolute inset-0 animate-call-ripple rounded-full border border-brand/60 bg-brand/10"
                  style={{ animationDelay: `${delay}s` }}
                />
              ))}
            {status === 'connecting' && (
              <span className="absolute -inset-3 animate-ring-spin rounded-full border-2 border-transparent border-t-brand-soft" />
            )}
            <div ref={remoteRingRef} className="call-level-ring relative rounded-full">
              <div
                className={`rounded-full p-1 ring-2 transition-colors duration-500 ${
                  reconnecting ? 'ring-amber-400/70' : 'ring-white/25'
                }`}
              >
                <CallAvatar peer={shownPeer} />
              </div>
            </div>
          </div>

          <h2 className="max-w-[80vw] truncate text-3xl font-black tracking-[-0.03em] drop-shadow">{peerName}</h2>
          {shownPeer.username && <p className="mt-1 text-sm font-medium text-white/60">@{shownPeer.username}</p>}
          <p
            className={`mt-4 inline-flex items-center gap-2 rounded-full bg-white/10 px-4 py-1.5 text-sm font-bold tabular-nums text-white/90 ring-1 ring-white/10 backdrop-blur ${
              connecting || reconnecting ? 'animate-status-blink' : ''
            }`}
          >
            {screenSharing && <MonitorUp size={14} className="text-brand-soft" />}
            {statusLabel}
          </p>
          {status === 'active' && remoteScreenSharing && (
            <p className="mt-2 text-xs font-semibold text-white/60">
              {peerName} {t('callPeerSharing')}
            </p>
          )}
          {!showRemoteVideo && status === 'active' && isVideoCall && !remoteCamOn && !remoteScreenSharing && (
            <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-white/60">
              <VideoOff size={13} /> {t('callPeerCameraOff')}
            </p>
          )}
        </div>

        {((error && status !== 'ended') || mediaSettingsKind) && (
          <div className="mt-5 flex flex-col items-center gap-2">
            {error && status !== 'ended' && <p className="max-w-sm text-sm font-semibold text-amber-300">{error}</p>}
            {mediaSettingsKind && (
              <button
                type="button"
                onClick={() => openMediaSettings(mediaSettingsKind)}
                className="rounded-full bg-white/10 px-4 py-2 text-xs font-bold ring-1 ring-white/15 transition hover:bg-white/20"
              >
                {t('callOpenSettings')}
              </button>
            )}
          </div>
        )}

        {soundBlocked && status !== 'incoming' && (
          <button
            type="button"
            onClick={resumeSound}
            className="mt-5 inline-flex animate-float-up items-center gap-2 rounded-full bg-brand px-4 py-2 text-sm font-bold text-white shadow-lg transition hover:bg-brand-hover"
          >
            <Volume2 size={16} /> {t('callTapToHear')}
          </button>
        )}
      </main>

      {/* Local picture-in-picture (draggable, snaps to corners) */}
      {showVideoStage && (
        <div
          onPointerDown={onPipDown}
          onPointerMove={onPipMove}
          onPointerUp={onPipUp}
          onPointerCancel={onPipUp}
          style={pipStyle}
          className={`absolute z-20 h-40 w-28 touch-none select-none overflow-hidden rounded-2xl bg-stone-900 shadow-[0_18px_40px_-14px_rgba(0,0,0,0.8)] ring-1 ring-white/20 sm:h-48 sm:w-36 ${
            pipPosition[corner]
          } ${dragOffset ? 'cursor-grabbing' : 'cursor-grab transition-all duration-300 ease-out'} ${
            showLocalPreview ? 'opacity-100' : 'opacity-70'
          }`}
        >
          <video
            ref={localVideoRef}
            autoPlay
            playsInline
            muted
            className={`h-full w-full object-cover ${screenSharing ? '' : '-scale-x-100'} ${
              showLocalPreview ? 'opacity-100' : 'opacity-0'
            } transition-opacity duration-300`}
          />
          {!showLocalPreview && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-white/70">
              <VideoOff size={22} />
            </div>
          )}
          <span className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[10px] font-bold text-white backdrop-blur">
            <span
              ref={localDotRef}
              className="call-level-dot h-1.5 w-1.5 rounded-full bg-emerald-400"
              style={{ '--level': 0 } as CSSProperties}
            />
            {t('callYou')}
          </span>
        </div>
      )}

      {/* Controls */}
      <footer
        className={`relative z-10 flex flex-col items-center gap-3 px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] transition-all duration-500 ${
          controlsHidden ? 'pointer-events-none translate-y-6 opacity-0' : 'translate-y-0 opacity-100'
        }`}
      >
        {status === 'ended' || leaving ? null : status === 'incoming' ? (
          <div className="flex animate-float-up items-start gap-14">
            <ControlButton onClick={reject} label={t('callDecline')} caption={t('callDecline')} tone="danger" glass="phone.down.fill">
              <PhoneOff size={26} />
            </ControlButton>
            <div className="relative">
              <span className="absolute left-1/2 top-0 h-16 w-16 -translate-x-1/2 animate-call-ripple rounded-full bg-emerald-500/40" />
              <ControlButton onClick={() => void accept()} label={t('callAccept')} caption={t('callAccept')} tone="accept" glass={callType === 'video' ? 'video.fill' : 'phone.fill'}>
                {callType === 'video' ? <Video size={26} /> : <Phone size={26} className="animate-call-wiggle" />}
              </ControlButton>
            </div>
          </div>
        ) : (
          <>
            <div className="call-controls flex animate-float-up items-start gap-2 rounded-[2rem] bg-black/35 px-3 pb-3 pt-3 ring-1 ring-white/10 backdrop-blur-xl sm:gap-3 sm:px-5">
              <ControlButton
                onClick={toggleMic}
                label={micEnabled ? t('callMute') : t('callUnmute')}
                caption={micEnabled ? t('callMicrophone') : t('callPeerMuted')}
                tone={micEnabled ? 'default' : 'toggled'}
                glass={micEnabled ? 'mic.fill' : 'mic.slash.fill'}
              >
                {micEnabled ? <Mic size={22} /> : <MicOff size={22} />}
              </ControlButton>

              {(callType === 'video' || status === 'active') && (
                <ControlButton
                  onClick={() => void toggleCam()}
                  label={camEnabled && !screenSharing ? t('callCameraOff') : t('callCameraOn')}
                  caption={t('callCamera')}
                  tone={camEnabled && !screenSharing ? 'default' : 'toggled'}
                  glass={camEnabled && !screenSharing ? 'video.fill' : 'video.slash.fill'}
                >
                  {camEnabled && !screenSharing ? <Video size={22} /> : <VideoOff size={22} />}
                </ControlButton>
              )}

              {status === 'active' && canShareScreen && (
                <ControlButton
                  onClick={() => void (screenSharing ? stopScreenShare() : shareScreen())}
                  label={screenSharing ? t('callStopShare') : t('callShareScreen')}
                  caption={screenSharing ? t('callStopShare') : t('callShareScreen')}
                  tone={screenSharing ? 'toggled' : 'default'}
                  glass={screenSharing ? 'rectangle.on.rectangle.slash' : 'rectangle.on.rectangle'}
                >
                  {screenSharing ? <ScreenShareOff size={22} /> : <ScreenShare size={22} />}
                </ControlButton>
              )}

              <ControlButton onClick={hangup} label={t('callEnd')} caption={t('callEnd')} tone="danger" glass="phone.down.fill">
                <PhoneOff size={26} />
              </ControlButton>
            </div>

            {/* Microphone picker — reflects what's detected on this device */}
            {mics.length > 1 && status === 'active' && (
              <label className="flex items-center gap-2 text-xs text-white/70">
                <Mic size={14} />
                <select
                  value={micId ?? ''}
                  onChange={(e) => void switchMic(e.target.value)}
                  className="max-w-[240px] truncate rounded-lg border border-white/20 bg-white/10 px-2 py-1 text-white outline-none backdrop-blur"
                >
                  {!micId && <option value="">{t('callMicrophone')}</option>}
                  {mics.map((d, i) => (
                    <option key={d.deviceId} value={d.deviceId} className="text-stone-900">
                      {d.label || `${t('callMicrophone')} ${i + 1}`}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
      </footer>
    </div>
  );
}
