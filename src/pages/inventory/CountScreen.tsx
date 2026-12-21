import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useAuth } from "../../lib/auth";
import { ApiError } from "../../lib/api";
import { claimZone, fmtQty, invCall, linesList, zoneDone, type LinesList } from "../../lib/inventory";
import { matchBarcode, STATUS_LABEL, type ItemTuple, isKnownCode } from "../../lib/inventoryMatch";
import { applyOp, emptyState, rowKey, undoOp, zoneRows, type LineState, type Op, type Row } from "../../lib/inventoryLines";
import { allQueued, allRejected, clearRejected, enqueue, local, newId, settle, type QueuedOp, type RejectedOp } from "../../lib/inventoryStore";
import { sound } from "../../lib/inventorySound";
import { useCatalog } from "./useCatalog";
import { useScannerInput } from "./useScannerInput";
import { InvHeader } from "./InvHeader";

type Tone = "info" | "ok" | "warn" | "error" | "alarm";
interface UndoEntry {
  lineId: string;
  zone: string;
  item_key: string | null;
  barcode: string;
}
type Keypad = { mode: "zone" } | { mode: "qty"; row: Row };
type Conflict = { zone: string; status: "active" | "done"; name: string | null };

const KEYPAD_SECONDS = 15;
const NOTE_SECONDS = 15;
const TAGS = ["וילון", "כרית", "שטיח", "מצעים", "מפה", "בד", "אביזר", "אחר"];

function stateFromServer(s: LinesList): LineState {
  const st = emptyState();
  for (const l of s.mine) st.lines.set(l.id, { id: l.id, zone: l.zone, item_key: l.item_key, barcode: l.barcode, quantity: Number(l.quantity), kind: l.kind, at: l.at });
  for (const r of s.mine_replaced) st.replacedScans.set(`${r.zone}|${rowKey(r.item_key, r.barcode ?? "")}`, r.scans);
  for (const n of s.notes) st.notes.set(n.barcode, n.note);
  for (const id of s.voided_ids) st.dead.add(id);
  return st;
}

function cloneState(s: LineState): LineState {
  return { lines: new Map(s.lines), replacedScans: new Map(s.replacedScans), notes: new Map(s.notes), dead: new Set(s.dead) };
}

export default function CountScreen() {
  const { id: countId = "" } = useParams();
  const { session } = useAuth();
  const token = session?.sessionToken ?? "";
  const phone = session?.phone ?? "";
  const [catalogReload, setCatalogReload] = useState(0);
  const cat = useCatalog(token, catalogReload);

  // ---------------------------------------------------------------- server snapshot + local queue
  const [snapshot, setSnapshot] = useState<LinesList | null>(null);
  const [loadError, setLoadError] = useState("");
  const baseRef = useRef<LineState>(emptyState());
  const [baseVer, setBaseVer] = useState(0);
  const [queue, setQueue] = useState<QueuedOp[]>([]);
  const [rejected, setRejected] = useState<RejectedOp[]>([]);
  const [online, setOnline] = useState(true);
  const lock = useRef<Promise<void>>(Promise.resolve());
  /** True once the server's lines were loaded at least once; until then the screen shows only this device's queue. */
  const loadedRef = useRef(false);

  const reloadQueue = useCallback(async () => {
    const [q, r] = await Promise.all([allQueued(), allRejected()]);
    setQueue(q.filter((x) => x.phone === phone));
    setRejected(r.filter((x) => x.phone === phone && x.countId === countId));
  }, [phone, countId]);

  /** Runs one sync step at a time, so a snapshot never overwrites a push that finished meanwhile. */
  const serial = useCallback((fn: () => Promise<void>) => {
    const next = lock.current.then(fn, fn);
    lock.current = next.catch(() => {});
    return next;
  }, []);

  const refresh = useCallback(
    () =>
      serial(async () => {
        try {
          const s = await linesList(token, countId);
          baseRef.current = stateFromServer(s);
          loadedRef.current = true;
          setBaseVer((v) => v + 1);
          setSnapshot(s);
          setOnline(true);
          setLoadError("");
        } catch (e) {
          if (e instanceof ApiError && e.status === 0) setOnline(false);
          else if (e instanceof ApiError) setLoadError(e.message);
        }
      }),
    [serial, token, countId],
  );

  const push = useCallback(
    () =>
      serial(async () => {
        const mine = (await allQueued()).filter((x) => x.phone === phone);
        for (let i = 0; i < mine.length; i += 200) {
          const batch = mine.slice(i, i + 200);
          let results: { uid: string; ok: boolean; error?: string }[];
          try {
            const res = await invCall<{ results: { uid: string; ok: boolean; error?: string }[] }>(token, "lines_push", {
              ops: batch.map((b) => b.op),
            });
            results = res.results;
            setOnline(true);
            // The server is reachable again but its lines were never loaded (the page opened offline):
            // load them now, or the screen would show only what this device sent.
            if (!loadedRef.current) void refresh();
          } catch (e) {
            if (e instanceof ApiError && e.status === 0) setOnline(false);
            break; // keep the queue; try again later
          }
          const byUid = new Map(results.map((r) => [r.uid, r]));
          const done: number[] = [];
          const refused: { q: QueuedOp; error: string }[] = [];
          for (const b of batch) {
            const r = byUid.get(b.op.uid);
            if (r?.ok) {
              done.push(b.seq!);
              if (b.countId === countId) applyOp(baseRef.current, b.op);
            } else refused.push({ q: b, error: r?.error ?? "השרת לא אישר" });
          }
          await settle(done, refused);
          setBaseVer((v) => v + 1);
        }
        await reloadQueue();
      }),
    [serial, phone, token, countId, reloadQueue, refresh],
  );

  useEffect(() => {
    void reloadQueue().then(() => refresh()).then(() => push());
    const t = setInterval(() => void push(), 10_000);
    const r = setInterval(() => void refresh(), 60_000);
    const on = () => void push().then(() => refresh());
    addEventListener("online", on);
    return () => {
      clearInterval(t);
      clearInterval(r);
      removeEventListener("online", on);
    };
  }, [reloadQueue, refresh, push]);

  const view = useMemo(() => {
    const s = cloneState(baseRef.current);
    for (const q of queue) if (q.countId === countId) applyOp(s, q.op);
    return s;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseVer, queue, countId]);

  const pendingHere = queue.filter((q) => q.countId === countId).length;
  const pendingAll = queue.length;
  const countOpen = snapshot ? snapshot.count.status === "open" : true;

  // ---------------------------------------------------------------- screen state
  const [zone, setZoneState] = useState<string>(() => local.get(`zone:${countId}`, ""));
  const setZone = (z: string) => {
    setZoneState(z);
    local.set(`zone:${countId}`, z);
  };
  const [msg, setMsg] = useState<{ text: string; tone: Tone; code?: string }>({ text: "ירייה מוסיפה 1. לתיקון כמות לחץ על המספר.", tone: "info" });
  const [alarm, setAlarm] = useState(false);
  const [picking, setPicking] = useState<{ code: string; items: ItemTuple[] } | null>(null);
  const [keypad, setKeypad] = useState<Keypad | null>(null);
  const [kv, setKv] = useState("");
  const [kLeft, setKLeft] = useState(KEYPAD_SECONDS);
  const [note, setNote] = useState<{ barcode: string; text: string } | null>(null);
  const [nLeft, setNLeft] = useState(NOTE_SECONDS);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [busy, setBusy] = useState(false);
  const [doneArm, setDoneArm] = useState(false);
  const [lastShot, setLastShot] = useState<string | null>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const noteLog = useRef<[number, number][]>([]);

  const say = (text: string, tone: Tone = "info", code?: string) => setMsg({ text, tone, code });

  // ---------------------------------------------------------------- recording
  const record = useCallback(
    async (op: Op) => {
      try {
        await enqueue({ phone, countId, op, queuedAt: new Date().toISOString() });
      } catch {
        sound.error();
        say("השמירה במכשיר נכשלה. אל תסגור את הדף ופנה למנהל.", "error");
        return false;
      }
      await reloadQueue();
      setTimeout(() => void push(), 300);
      return true;
    },
    [phone, countId, reloadQueue, push],
  );

  const pushUndo = (e: UndoEntry) => {
    const list = local.get<UndoEntry[]>(`undo:${countId}`, []);
    list.push(e);
    local.set(`undo:${countId}`, list.slice(-100));
  };

  const describe = (it: ItemTuple) => [it[1] || "ללא שם", it[3], it[4]].filter(Boolean).join(" · ");

  const recordScan = async (code: string, item: ItemTuple | null) => {
    const id = newId();
    const op: Op = { op: "scan", uid: id, id, count_id: countId, zone, item_key: item ? item[0] : null, barcode: code, at: new Date().toISOString() };
    if (!(await record(op))) return;
    pushUndo({ lineId: id, zone, item_key: op.item_key, barcode: code });
    setLastShot(rowKey(op.item_key, code));
    if (!item) {
      setAlarm(true);
      sound.alarm();
      say(`ברקוד לא מוכר: ${code}. נשמר לבדיקה במשרד. אפשר להמשיך לסרוק.`, "alarm", code);
      return;
    }
    setAlarm(false);
    const after = zoneRows(view, zone).find((r) => r.key === rowKey(item[0], code));
    const qty = (after?.quantity ?? 0) + 1;
    if (item[5] !== "active") {
      sound.warn();
      say(`${describe(item)} · כמות ${fmtQty(qty)} · שים לב: פריט ${STATUS_LABEL[item[5]]}`, "warn");
    } else {
      sound.ok();
      say(`${describe(item)} · כמות ${fmtQty(qty)}`, "ok");
    }
  };

  // ---------------------------------------------------------------- scans
  const onScan = (code: string) => {
    if (keypad) {
      closeKeypad();
      say("הכמות לא עודכנה כי נסרק ברקוד.", "error");
    }
    if (!cat.catalog) {
      sound.error();
      return say("רשימת הפריטים עדיין נטענת. הסריקה לא נרשמה.", "error");
    }
    if (!countOpen) {
      sound.error();
      return say("הספירה סגורה. הסריקה לא נרשמה.", "error");
    }
    if (picking || conflict) {
      sound.error();
      return say(picking ? "בחר קודם את הפריט מהרשימה. הסריקה לא נרשמה." : "ענה קודם על שאלת האזור. הסריקה לא נרשמה.", "error");
    }
    if (!zone) {
      sound.error();
      return say('בחר אזור קודם: לחץ על "בחר אזור". הסריקה לא נרשמה.', "error");
    }
    const m = matchBarcode(cat.catalog, code, local.get<Record<string, string>>("picks", {})[code]);
    if (m.kind === "one") return void recordScan(code, m.item);
    if (m.kind === "none") return void recordScan(code, null);
    sound.warn();
    setPicking({ code, items: m.items });
    say(`הברקוד משותף ל-${m.items.length} פריטים. בחר את הנכון:`, "warn");
  };

  const choose = (it: ItemTuple | null) => {
    const p = picking;
    setPicking(null);
    if (!p) return;
    if (!it) return say("בוטל. הסריקה לא נרשמה.", "info");
    const picks = local.get<Record<string, string>>("picks", {});
    picks[p.code] = it[0];
    local.set("picks", picks);
    void recordScan(p.code, it);
  };

  // A note field is open: the scanner types into it. A scan typed there (12+ digits in under 2 seconds, then Enter)
  // is taken out of the note, the note is saved, and the scan is counted.
  const onNoteKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" && e.key !== "Tab") return;
    e.preventDefault();
    const v = e.currentTarget.value;
    const m = /(\d{12,})\s*$/.exec(v);
    if (m) {
      const startLen = m.index + 1;
      const first = noteLog.current.find(([, len]) => len >= startLen);
      if (first && Date.now() - first[0] < 2000) {
        const keep = v.slice(0, m.index).trim();
        saveNote(keep, "ההערה נשמרה. הסריקה נקלטה.");
        onScan(m[1]);
        return;
      }
    }
    saveNote(v.trim());
  };

  const listening = !!cat.catalog && countOpen && !note;
  const { focusLost, regainFocus, hiddenInput, testInfo } = useScannerInput({
    enabled: listening,
    isKnown: (c) => (cat.catalog ? isKnownCode(cat.catalog, c) : false),
    onScan: (e) => onScan(e.code),
    onReject: (r) => {
      sound.error();
      say(r.reason, "error");
    },
  });

  // ---------------------------------------------------------------- keypad (zone / quantity)
  useEffect(() => {
    if (!keypad) return;
    if (kLeft <= 0) {
      const wasZone = keypad.mode === "zone";
      closeKeypad();
      sound.error();
      say(wasZone ? "עברו 15 שניות בלי נגיעה. האזור לא שונה." : "עברו 15 שניות בלי נגיעה. הכמות לא שונתה.", "error");
      return;
    }
    const t = setTimeout(() => setKLeft((n) => n - 1), 1000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keypad, kLeft]);

  const openKeypad = (k: Keypad) => {
    if (picking || conflict) return say("סיים קודם את הבחירה הפתוחה.", "error");
    setKeypad(k);
    setKv("");
    setKLeft(KEYPAD_SECONDS);
  };
  function closeKeypad() {
    setKeypad(null);
    setKv("");
  }
  const press = (k: string) => {
    setKLeft(KEYPAD_SECONDS);
    if (k === "⌫") return setKv((v) => v.slice(0, -1));
    if (k === ".") return setKv((v) => (v.includes(".") ? v : (v || "0") + "."));
    setKv((v) => {
      const max = keypad?.mode === "zone" ? 4 : 10;
      if (v.length >= max) return v;
      if (/\.\d{3}$/.test(v)) return v;
      return v === "0" ? k : v + k;
    });
  };
  const saveKeypad = async () => {
    if (!keypad) return;
    setKLeft(KEYPAD_SECONDS);
    if (keypad.mode === "zone") {
      if (!/^\d{1,4}$/.test(kv)) return say("הקלד מספר אזור.", "error");
      const z = String(Number(kv));
      closeKeypad();
      await takeZone(z, false);
      return;
    }
    if (!/^\d{1,9}(\.\d{1,3})?$/.test(kv)) return say("הקלד כמות תקינה: 0 ומעלה, עד 3 ספרות אחרי הנקודה.", "error");
    const r = keypad.row;
    const id = newId();
    const q = Number(kv);
    closeKeypad();
    if (await record({ op: "set", uid: id, id, count_id: countId, zone: r.zone, item_key: r.item_key, barcode: r.barcode, quantity: q, at: new Date().toISOString() })) {
      sound.ok();
      say(`עודכן: ${rowName(r)} · כמות ${fmtQty(q)}`, "ok");
    }
  };

  // ---------------------------------------------------------------- zones
  const takeZone = async (z: string, force: boolean) => {
    setBusy(true);
    try {
      const res = await claimZone(token, countId, z, force);
      if (res.status === "conflict") {
        setConflict({ zone: z, status: res.zone_status, name: res.claimed_by_name });
        sound.warn();
        return;
      }
      setConflict(null);
      setZone(z);
      setAlarm(false);
      say(`אזור ${z}. אפשר לסרוק.`, "ok");
      void refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) {
        // Offline: the zone is used now and claimed when the connection is back; a conflict cannot be checked.
        setZone(z);
        const id = newId();
        await record({ op: "claim", uid: id, count_id: countId, zone: z });
        say(`אזור ${z}. אין חיבור, ולכן לא נבדק אם סופר אחר כבר באזור הזה.`, "warn");
      } else {
        sound.error();
        say(e instanceof Error ? e.message : "האזור לא נקבע.", "error");
      }
    } finally {
      setBusy(false);
    }
  };

  const finishZone = async () => {
    if (!doneArm) {
      setDoneArm(true);
      setTimeout(() => setDoneArm(false), 4000);
      return;
    }
    setDoneArm(false);
    setBusy(true);
    try {
      await zoneDone(token, countId, zone);
      say(`אזור ${zone} סומן כהסתיים. בחר אזור חדש.`, "ok");
      setZone("");
      void refresh();
    } catch (e) {
      sound.error();
      say(e instanceof ApiError && e.status === 0 ? "אין חיבור. אפשר לסיים אזור רק כשיש רשת." : (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  // ---------------------------------------------------------------- undo
  const undo = async () => {
    if (picking || conflict) return say("סיים קודם את הבחירה הפתוחה.", "error");
    const list = local.get<UndoEntry[]>(`undo:${countId}`, []);
    let entry = list.pop() ?? null;
    if (!entry) {
      // After a reload: the latest scan line of mine in this zone.
      const last = [...view.lines.values()].filter((l) => l.kind === "scan" && l.zone === zone).sort((a, b) => (a.at < b.at ? 1 : -1))[0];
      if (last) entry = { lineId: last.id, zone: last.zone, item_key: last.item_key, barcode: last.barcode };
    }
    const op = undoOp(view, entry, countId, newId, new Date().toISOString());
    local.set(`undo:${countId}`, list);
    if (!op) return say("אין סריקה לביטול.", "error");
    if (await record(op)) {
      setAlarm(false);
      say("הסריקה האחרונה בוטלה (הורד 1).", "ok");
    }
  };

  // ---------------------------------------------------------------- notes on unknown barcodes
  useEffect(() => {
    if (!note) return;
    if (nLeft <= 0) {
      saveNote(noteRef.current?.value.trim() ?? note.text, "עברו 15 שניות. ההערה נשמרה, חזרה לסריקה.");
      return;
    }
    const t = setTimeout(() => setNLeft((n) => n - 1), 1000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note, nLeft]);

  const openNote = (r: Row) => {
    closeKeypad();
    noteLog.current = [];
    setNote({ barcode: r.barcode, text: view.notes.get(r.barcode) ?? "" });
    setNLeft(NOTE_SECONDS);
    setTimeout(() => noteRef.current?.focus(), 50);
  };
  function saveNote(text: string, message = "ההערה נשמרה.") {
    const n = note;
    setNote(null);
    regainFocus();
    if (!n) return;
    const id = newId();
    void record({ op: "note", uid: id, count_id: countId, barcode: n.barcode, note: text });
    say(message, "ok");
  }

  // ---------------------------------------------------------------- rendering helpers
  const item = (key: string | null) => (key && cat.catalog ? cat.catalog.byKey.get(key) ?? null : null);
  const rowName = (r: Row) => (r.item_key ? item(r.item_key)?.[1] || r.item_key : "ברקוד לא מוכר");
  const rows = zone ? zoneRows(view, zone) : [];
  const units = rows.reduce((n, r) => n + r.quantity, 0);

  const elsewhere = (r: Row) => {
    const parts: string[] = [];
    const mineOther = new Map<string, number>();
    for (const l of view.lines.values())
      if (l.zone !== zone && rowKey(l.item_key, l.barcode) === r.key) mineOther.set(l.zone, (mineOther.get(l.zone) ?? 0) + l.quantity);
    for (const [z, q] of mineOther) parts.push(`אזור ${z}: ${fmtQty(q)}`);
    for (const e of snapshot?.elsewhere ?? [])
      if (rowKey(e.item_key, e.barcode ?? "") === r.key) parts.push(`${e.zone === zone ? "סופר אחר באזור הזה" : `אזור ${e.zone} (סופר אחר)`}: ${fmtQty(e.quantity)}`);
    return parts;
  };

  const canWake = typeof navigator !== "undefined" && "wakeLock" in navigator;

  return (
    <div className={`inv-count${alarm ? " inv-alarm" : ""}`} onPointerDown={() => sound.unlock()}>
      {hiddenInput}
      <InvHeader title={snapshot ? `ספירה ${snapshot.count.count_date.split("-").reverse().join("/")} · מחסן ${snapshot.count.warehouse}` : "ספירת מלאי"} />
      <div className="inv-wrap">
        <div className="inv-bar">
          <button type="button" className="inv-btn inv-zone-btn" onClick={() => openKeypad({ mode: "zone" })} disabled={busy}>
            {zone ? `אזור ${zone}` : "בחר אזור"}
          </button>
          <div className={`inv-listen${listening && !focusLost ? "" : " off"}`}>
            <b>{listening && !focusLost ? "מוכן לסריקה" : "לא מאזין"}</b>
            <span className="inv-partial" dir="ltr">
              {testInfo.partial}
            </span>
          </div>
        </div>
        <div className="inv-status-line">
          <span className={pendingAll ? "inv-pending" : "inv-saved"}>{pendingAll ? `${pendingAll} ממתינים לשליחה` : "נשמר בשרת"}</span>
          {!online && <span className="inv-pending">אין חיבור</span>}
          {!snapshot && <span className="inv-pending">הכמויות מהשרת עוד לא נטענו: מוצגות רק הסריקות מהמכשיר הזה</span>}
          {!canWake && <span className="muted">המסך עלול לכבות: הארך את זמן כיבוי המסך בהגדרות</span>}
          {pendingHere > 0 && pendingAll > pendingHere && <span className="muted">({pendingHere} בספירה הזו)</span>}
        </div>
        {cat.message && <div className={cat.error ? "error-box" : "notice-box"}>{cat.message}</div>}
        {loadError && <div className="error-box">{loadError}</div>}
        {!countOpen && <div className="error-box">הספירה סגורה. אי אפשר לסרוק בה.</div>}
        {rejected.length > 0 && (
          <div className="error-box">
            {rejected.length} פעולות לא נשמרו בשרת: {rejected[0].error}
            <button
              type="button"
              className="btn-link"
              onClick={() => void clearRejected(phone, countId).then(reloadQueue)}
            >
              הבנתי
            </button>
          </div>
        )}

        <p className={`inv-msg inv-msg-${msg.tone}`} role="status">
          {msg.text}
          {msg.tone === "alarm" && msg.code && (
            <span className="inv-msg-code" dir="ltr">
              {msg.code}
            </span>
          )}
        </p>

        {picking && (
          <div className="inv-pick">
            {picking.items.slice(0, 40).map((it) => (
              <button type="button" key={it[0]} className="inv-pick-item" onClick={() => choose(it)}>
                <b>{it[1] || "ללא שם"}</b>
                <small>
                  מפתח <bdi>{it[0]}</bdi>
                  {it[3] ? ` · ${it[3]}` : ""}
                  {it[4] ? ` · ${it[4]}` : ""}
                  {it[5] !== "active" ? ` · ${STATUS_LABEL[it[5]]}` : ""}
                </small>
              </button>
            ))}
            <button type="button" className="inv-btn" onClick={() => choose(null)}>
              ביטול
            </button>
          </div>
        )}

        {conflict && (
          <div className="inv-conflict">
            <p>
              {conflict.status === "done"
                ? `אזור ${conflict.zone} כבר סומן כהסתיים${conflict.name ? ` אצל ${conflict.name}` : ""}.`
                : `אזור ${conflict.zone} נמצא בספירה אצל ${conflict.name ?? "סופר אחר"}.`}{" "}
              כמויות של אותו פריט מסתכמות, ולכן ספירה כפולה תכפיל כמות.
            </p>
            <div className="inv-row2">
              <button type="button" className="inv-btn inv-btn-danger" onClick={() => void takeZone(conflict.zone, true)} disabled={busy}>
                להמשיך בכל זאת
              </button>
              <button type="button" className="inv-btn" onClick={() => setConflict(null)}>
                אזור אחר
              </button>
            </div>
          </div>
        )}

        <div className="inv-row2">
          <button type="button" className="inv-btn" onClick={() => void undo()}>
            בטל סריקה אחרונה
          </button>
          {zone && (
            <button type="button" className={`inv-btn${doneArm ? " inv-btn-danger" : ""}`} onClick={() => void finishZone()} disabled={busy}>
              {doneArm ? "לחץ שוב לאישור" : `סיים אזור ${zone}`}
            </button>
          )}
        </div>

        {zone && (
          <h2 className="inv-zone-title">
            אזור {zone}: {rows.length} פריטים · {fmtQty(units)} יחידות
          </h2>
        )}
        <div className="inv-rows">
          {rows.map((r) => {
            const it = item(r.item_key);
            const other = elsewhere(r);
            return (
              <div key={r.key} className={`inv-item${r.key === lastShot ? " inv-item-new" : ""}${r.item_key ? "" : " inv-item-unknown"}`}>
                <div className="inv-item-main">
                  <b>{rowName(r)}</b>
                  {it?.[6] && <small className="muted">בחשבשבת: {it[6]}</small>}
                  <small>
                    {r.item_key ? (
                      <>
                        מפתח <bdi>{r.item_key}</bdi>
                        {it?.[3] ? ` · ${it[3]}` : ""}
                        {it?.[4] ? ` · ${it[4]}` : ""}
                      </>
                    ) : (
                      <>
                        ברקוד <bdi dir="ltr">{r.barcode}</bdi>
                      </>
                    )}
                    {` · ${r.scans} סריקות`}
                    {r.edited ? " · כמות תוקנה ידנית" : ""}
                  </small>
                  {it && it[5] !== "active" && <span className="inv-chip-warn">פריט {STATUS_LABEL[it[5]]}</span>}
                  {other.length > 0 && <small className="muted">נספר גם: {other.join(" · ")}</small>}
                </div>
                <button type="button" className="inv-qty" onClick={() => openKeypad({ mode: "qty", row: r })} aria-label="עדכן כמות">
                  {fmtQty(r.quantity)}
                </button>
                {!r.item_key && (
                  <button type="button" className="inv-note-btn" onClick={() => openNote(r)}>
                    {view.notes.get(r.barcode) ? `הערה: ${view.notes.get(r.barcode)}` : "+ הוסף הערה על המוצר"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <p className="inv-foot">
          <Link to="/inventory/scanner-test">בדיקת סורק</Link>
          {cat.version && (
            <button type="button" className="btn-link" onClick={() => setCatalogReload((n) => n + 1)}>
              רענן רשימת פריטים
            </button>
          )}
        </p>
      </div>

      {keypad && (
        <div className="inv-sheet" onPointerDown={() => setKLeft(KEYPAD_SECONDS)}>
          <p className="inv-sheet-title">{keypad.mode === "zone" ? "מספר אזור" : `${rowName(keypad.row)} · כמות כוללת באזור כרגע ${fmtQty(keypad.row.quantity)}`}</p>
          <div className="inv-kv" dir="ltr">
            {kv || "\u00a0"}
          </div>
          <div className="inv-keys" dir="ltr">
            {["7", "8", "9", "4", "5", "6", "1", "2", "3", keypad.mode === "zone" ? "" : ".", "0", "⌫"].map((k, i) => (
              <button type="button" key={i} disabled={!k} onClick={() => press(k)}>
                {k}
              </button>
            ))}
          </div>
          <div className="inv-row2">
            <button type="button" className="inv-btn inv-btn-primary" onClick={() => void saveKeypad()}>
              שמור
            </button>
            <button type="button" className="inv-btn" onClick={() => (closeKeypad(), say("בוטל.", "info"))}>
              ביטול
            </button>
          </div>
          <div className="inv-timer" style={{ width: `${(kLeft / KEYPAD_SECONDS) * 100}%` }} />
        </div>
      )}

      {note && (
        <div className="inv-sheet">
          <p className="inv-sheet-title">
            הערה לברקוד לא מוכר <bdi dir="ltr">{note.barcode}</bdi>
          </p>
          <div className="inv-tags">
            {TAGS.map((t) => (
              <button
                type="button"
                key={t}
                onClick={() => {
                  setNLeft(NOTE_SECONDS);
                  const el = noteRef.current;
                  if (el) el.value = `${el.value.trim() ? el.value.trim() + " " : ""}${t} `;
                }}
              >
                {t}
              </button>
            ))}
          </div>
          <textarea
            ref={noteRef}
            className="inv-note-text"
            rows={3}
            defaultValue={note.text}
            placeholder="מה המוצר? צבע, מידה, איפה מונח"
            onInput={(e) => {
              setNLeft(NOTE_SECONDS);
              noteLog.current.push([Date.now(), e.currentTarget.value.length]);
            }}
            onKeyDown={onNoteKey}
          />
          <small className="muted">
            אם המקלדת לא עולה כשהסורק מחובר: הגדרות ← מערכת ← שפות וקלט ← מקלדת פיזית ← "הצג מקלדת וירטואלית". התגיות עובדות תמיד.
          </small>
          <div className="inv-row2">
            <button type="button" className="inv-btn inv-btn-primary" onClick={() => saveNote(noteRef.current?.value.trim() ?? "")}>
              שמור הערה
            </button>
            <button type="button" className="inv-btn" onClick={() => (setNote(null), regainFocus(), say("בוטל.", "info"))}>
              ביטול
            </button>
          </div>
          <div className="inv-timer" style={{ width: `${(nLeft / NOTE_SECONDS) * 100}%` }} />
        </div>
      )}

      {focusLost && listening && (
        <button type="button" className="inv-lost" onClick={regainFocus}>
          הסריקה מושהית
          <small>גע כאן כדי להמשיך לסרוק</small>
        </button>
      )}
    </div>
  );
}
