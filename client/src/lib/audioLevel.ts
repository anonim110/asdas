import { useEffect, type RefObject } from 'react';

// One shared AudioContext for every level meter (browsers cap how many may
// exist, and each needs a user gesture to start).
let sharedCtx: AudioContext | null = null;

function audioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!sharedCtx) {
    const AC =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    sharedCtx = new AC();
  }
  return sharedCtx;
}

/**
 * Drives a `--level` CSS custom property (0 → 1) on `ref` from the loudness of
 * an audio stream, so a "speaking" ring can react in real time WITHOUT
 * re-rendering React on every animation frame.
 *
 * `version` should change whenever the stream gains an audio track (a
 * MediaStreamAudioSourceNode only sees the tracks present when it is created).
 */
export function useAudioLevel(ref: RefObject<HTMLElement>, stream: MediaStream | null, version = 0) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.setProperty('--level', '0');
    if (!stream || stream.getAudioTracks().length === 0) return;

    const ctx = audioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});

    let source: MediaStreamAudioSourceNode;
    try {
      source = ctx.createMediaStreamSource(stream);
    } catch {
      return;
    }
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.55;
    source.connect(analyser); // deliberately NOT connected to the speakers

    const samples = new Uint8Array(analyser.fftSize);
    let raf = 0;
    let smooth = 0;
    let lastFrame = 0;

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - lastFrame < 55) return; // ~18 fps is plenty for a glow
      lastFrame = now;
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i += 1) {
        const v = (samples[i] - 128) / 128;
        sum += v * v;
      }
      const target = Math.min(1, Math.sqrt(sum / samples.length) * 4.5);
      smooth = smooth * 0.55 + target * 0.45;
      el.style.setProperty('--level', smooth < 0.02 ? '0' : smooth.toFixed(3));
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      try {
        source.disconnect();
        analyser.disconnect();
      } catch {
        /* already disconnected */
      }
      el.style.setProperty('--level', '0');
    };
  }, [ref, stream, version]);
}
