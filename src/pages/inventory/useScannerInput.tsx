import { useCallback, useEffect, useRef, useState } from "react";
import { ScanAssembler, type RejectEvent, type ScanEvent } from "../../lib/inventoryScanner";

interface Options {
  /** False = the screen can't take scans right now (shown as "לא מאזין"); keys are still read so no scan is swallowed silently. */
  enabled: boolean;
  isKnown: (code: string) => boolean;
  onScan: (e: ScanEvent) => void;
  onReject: (e: RejectEvent) => void;
}

const isTextField = (el: Element | null) =>
  !!el && el.getAttribute("data-scan-sink") !== "1" && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && (el as HTMLInputElement).type !== "button"));

/**
 * Listens for the scanner anywhere on the page: a keydown listener on the
 * document plus a hidden input that keeps focus (for terminals that inject
 * text). A real text field in focus (a note) pauses it. Also keeps the screen
 * on (Screen Wake Lock, renewed when the page becomes visible again) and
 * reports when the window lost focus, because then the scanner types
 * somewhere else and no code on a web page can catch it.
 */
export function useScannerInput(opts: Options) {
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const inputRef = useRef<HTMLInputElement>(null);
  const [partial, setPartial] = useState("");
  const [focusLost, setFocusLost] = useState(false);
  const asmRef = useRef<ScanAssembler | null>(null);

  if (!asmRef.current) {
    asmRef.current = new ScanAssembler({
      isKnown: (c) => optsRef.current.isKnown(c),
      onScan: (e) => optsRef.current.onScan(e),
      onReject: (e) => optsRef.current.onReject(e),
      onProgress: (p) => setPartial(p),
    });
  }

  const regainFocus = useCallback(() => {
    window.focus();
    if (!isTextField(document.activeElement)) inputRef.current?.focus({ preventScroll: true });
    setFocusLost(false);
  }, []);

  useEffect(() => {
    const asm = asmRef.current!;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTextField(document.activeElement)) return;
      if (e.key === "Unidentified" || e.key === "Process") return; // text goes to the hidden input
      if (asm.key(e.key, e.code)) e.preventDefault();
    };
    const keepFocus = (e: Event) => {
      const t = e.target as Element | null;
      if (isTextField(t) || isTextField(document.activeElement)) return;
      setTimeout(() => {
        if (!isTextField(document.activeElement)) inputRef.current?.focus({ preventScroll: true });
      }, 0);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("click", keepFocus);
    inputRef.current?.focus({ preventScroll: true });

    const check = () => {
      const lost = !document.hasFocus() || document.visibilityState !== "visible";
      setFocusLost(lost);
      if (lost) asm.reset();
    };
    const onBlur = () => setTimeout(check, 150);
    addEventListener("blur", onBlur);
    addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    const poll = setInterval(check, 1000);

    // Keep the screen on while counting.
    let lock: { release: () => Promise<void>; addEventListener: (t: string, f: () => void) => void } | null = null;
    const wake = async () => {
      try {
        const wl = (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<typeof lock> } }).wakeLock;
        if (!lock && wl && document.visibilityState === "visible") {
          lock = await wl.request("screen");
          lock?.addEventListener("release", () => (lock = null));
        }
      } catch {
        // denied or not supported; the screen shows a hint
      }
    };
    void wake();
    document.addEventListener("visibilitychange", wake);
    document.addEventListener("pointerdown", wake);

    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("click", keepFocus);
      removeEventListener("blur", onBlur);
      removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
      clearInterval(poll);
      document.removeEventListener("visibilitychange", wake);
      document.removeEventListener("pointerdown", wake);
      void lock?.release().catch(() => {});
    };
  }, []);

  const hiddenInput = (
    <input
      ref={inputRef}
      data-scan-sink="1"
      className="inv-sink"
      aria-hidden="true"
      tabIndex={-1}
      inputMode="none"
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      onInput={(e) => {
        const v = e.currentTarget.value;
        e.currentTarget.value = "";
        if (v) asmRef.current!.text(v);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.preventDefault();
      }}
    />
  );

  return { focusLost, regainFocus, hiddenInput, testInfo: { partial } };
}
