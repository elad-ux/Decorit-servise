/**
 * Sounds and vibration for the scan screen, generated in the browser (no
 * audio files). Three clearly different signals: a short high beep for a good
 * scan, a low buzz for an error, and a three-tone falling alarm for an unknown
 * barcode.
 */
let ctx: AudioContext | null = null;

function ac(): AudioContext | null {
  try {
    ctx = ctx ?? new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

function tone(freq: number, start: number, dur: number, type: OscillatorType = "sine", gain = 0.15) {
  const c = ac();
  if (!c) return;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.value = gain;
  o.connect(g).connect(c.destination);
  o.start(c.currentTime + start);
  o.stop(c.currentTime + start + dur);
}

function vibrate(p: number | number[]) {
  try {
    navigator.vibrate?.(p);
  } catch {
    // not supported
  }
}

export const sound = {
  /** Unlock audio on the first touch (browsers block sound until a gesture). */
  unlock() {
    ac();
  },
  ok() {
    tone(1200, 0, 0.08);
    vibrate(40);
  },
  /** A good scan that still needs attention (item under review / inactive). */
  warn() {
    tone(900, 0, 0.08);
    tone(900, 0.12, 0.08);
    vibrate([60, 60, 60]);
  },
  error() {
    tone(220, 0, 0.35, "sawtooth", 0.12);
    vibrate([200, 80, 200]);
  },
  alarm() {
    [880, 620, 440].forEach((f, i) => tone(f, i * 0.22, 0.18, "square", 0.12));
    vibrate([400, 100, 400, 100, 400]);
  },
};
