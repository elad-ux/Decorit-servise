/**
 * Turns keyboard-wedge input from a barcode scanner into scans.
 *
 * Two channels feed the same assembler:
 *  - keydown on the document (Bluetooth scanners, most terminals);
 *  - a hidden input that keeps focus, for terminals that inject the text into
 *    the focused element instead of sending key presses (Urovo).
 * The keydown handler calls preventDefault on every character it takes, so
 * those characters never reach the hidden input; a code that still arrives on
 * both channels within DUP_WINDOW_MS is dropped the second time.
 *
 * A scan ends on Enter or Tab. Without a suffix it ends after IDLE_MS without
 * input, and only if it is a valid EAN-13 or an exact catalog match;
 * anything else is thrown away and reported as rejected. Typing speed alone
 * never decides (the owner's scanner types slowly).
 *
 * Pure logic (no DOM), so scripts/inventory-client-test.mjs can drive it with
 * fake key events and a fake clock.
 */

export const IDLE_MS = 1000;
const DUP_WINDOW_MS = 150;

export interface ScanEvent {
  code: string;
  /** "suffix" = ended by Enter/Tab; "idle" = accepted after the idle timeout. */
  end: "suffix" | "idle";
  channel: "key" | "text";
  firstAt: number;
  lastAt: number;
  chars: number;
}

export interface RejectEvent {
  partial: string;
  reason: string;
}

export function eanValid(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(code[i]) * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(code[12]);
}

const PUNCT_BY_CODE: Record<string, string> = {
  Minus: "-",
  Equal: "=",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  BracketLeft: "[",
  BracketRight: "]",
  Space: " ",
};

/**
 * The character a scanner meant, also when the phone's keyboard layout is
 * Hebrew: letters in a key like T-777-A arrive as Hebrew letters, so the
 * physical key (event.code) decides. Digits are already right.
 */
export function charFromKey(key: string, code: string): string {
  if (key.length !== 1) return "";
  if (/[\u0590-\u05FF]/.test(key)) {
    const m = /^Key([A-Z])$/.exec(code);
    if (m) return m[1];
    const d = /^(?:Digit|Numpad)(\d)$/.exec(code);
    if (d) return d[1];
    return PUNCT_BY_CODE[code] ?? key;
  }
  return key;
}

export interface AssemblerOptions {
  onScan: (e: ScanEvent) => void;
  onReject: (e: RejectEvent) => void;
  /** Exact catalog match, for scans that arrive without Enter/Tab. */
  isKnown: (code: string) => boolean;
  /** Called with the text typed so far (for the "what's being read" display). */
  onProgress?: (partial: string) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  now?: () => number;
}

export class ScanAssembler {
  private buf = "";
  private firstAt = 0;
  private lastAt = 0;
  private channel: "key" | "text" = "key";
  private timer: unknown = null;
  private last: { code: string; at: number; channel: "key" | "text" } | null = null;
  private o: Required<AssemblerOptions>;

  constructor(opts: AssemblerOptions) {
    this.o = {
      onProgress: () => {},
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      now: () => Date.now(),
      ...opts,
    };
  }

  /** A keydown. Returns true when the key was taken (the caller should preventDefault). */
  key(key: string, code: string): boolean {
    if (key === "Enter" || key === "Tab") {
      if (!this.buf) return key === "Enter";
      this.finish("suffix");
      return true;
    }
    const ch = charFromKey(key, code);
    if (!ch) return false;
    this.add(ch, "key");
    return true;
  }

  /** Text that arrived in the hidden input (terminals that inject text). */
  text(t: string) {
    for (const ch of t) {
      if (ch === "\n" || ch === "\r" || ch === "\t") {
        if (this.buf) this.finish("suffix");
      } else {
        this.add(ch, "text");
      }
    }
  }

  /** Drops whatever was typed so far without reporting it (e.g. the screen lost focus). */
  reset() {
    this.buf = "";
    if (this.timer !== null) this.o.clearTimer(this.timer);
    this.timer = null;
    this.o.onProgress("");
  }

  private add(ch: string, channel: "key" | "text") {
    const now = this.o.now();
    if (!this.buf) {
      this.firstAt = now;
      this.channel = channel;
    }
    this.buf += ch;
    this.lastAt = now;
    this.o.onProgress(this.buf);
    if (this.timer !== null) this.o.clearTimer(this.timer);
    this.timer = this.o.setTimer(() => this.idle(), IDLE_MS);
  }

  private idle() {
    this.timer = null;
    const code = this.buf.trim();
    if (!code) return this.reset();
    if (eanValid(code) || this.o.isKnown(code)) {
      this.finish("idle");
    } else {
      this.reset();
      this.o.onReject({ partial: code, reason: "נקלט רצף חלקי בלי סיום. הסריקה לא נרשמה, סרוק שוב." });
    }
  }

  private finish(end: "suffix" | "idle") {
    const code = this.buf.trim();
    const ev: ScanEvent = { code, end, channel: this.channel, firstAt: this.firstAt, lastAt: this.lastAt, chars: this.buf.length };
    this.reset();
    if (!code) return;
    const now = this.o.now();
    // The same scan arriving on the other channel too. Same-channel repeats are real scans.
    if (this.last && this.last.code === code && this.last.channel !== ev.channel && now - this.last.at < DUP_WINDOW_MS) return;
    this.last = { code, at: now, channel: ev.channel };
    this.o.onScan(ev);
  }
}
