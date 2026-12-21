import { useState } from "react";
import { useAuth } from "../../lib/auth";
import { eanValid, type ScanEvent } from "../../lib/inventoryScanner";
import { isKnownCode, matchBarcode, STATUS_LABEL } from "../../lib/inventoryMatch";
import { sound } from "../../lib/inventorySound";
import { useCatalog } from "./useCatalog";
import { useScannerInput } from "./useScannerInput";
import { InvHeader } from "./InvHeader";

interface Entry {
  at: number;
  ev?: ScanEvent;
  reject?: string;
}

/**
 * "בדיקת סורק": shows what arrived, its length, the check digit, the time from
 * the first to the last character and whether a suffix (Enter/Tab) came. Scans
 * here are never counted. This is the tool to decide whether a scanner is fast
 * and reliable enough in the browser.
 */
export default function ScannerTest() {
  const { session } = useAuth();
  const cat = useCatalog(session?.sessionToken ?? "");
  const [log, setLog] = useState<Entry[]>([]);
  const { focusLost, regainFocus, hiddenInput, testInfo } = useScannerInput({
    enabled: true,
    isKnown: (c) => (cat.catalog ? isKnownCode(cat.catalog, c) : false),
    onScan: (ev) => {
      const m = cat.catalog ? matchBarcode(cat.catalog, ev.code) : null;
      if (m?.kind === "none") sound.alarm();
      else sound.ok();
      setLog((l) => [{ at: Date.now(), ev }, ...l].slice(0, 100));
    },
    onReject: (r) => {
      sound.error();
      setLog((l) => [{ at: Date.now(), reject: r.partial }, ...l].slice(0, 100));
    },
  });
  const scans = log.filter((e) => e.ev);
  const avgMs = scans.length ? Math.round(scans.reduce((n, e) => n + (e.ev!.lastAt - e.ev!.firstAt) / Math.max(1, e.ev!.chars - 1), 0) / scans.length) : 0;

  return (
    <div className="inv-count" onPointerDown={() => sound.unlock()}>
      {hiddenInput}
      <InvHeader title="בדיקת סורק" />
      <div className="inv-wrap">
        <p className="muted">הסריקות כאן לא נכנסות לספירה. סרוק מוצרים מסוגים שונים ובדוק שכל הספרות הגיעו ושהשם נכון.</p>
        {cat.message && <div className={cat.error ? "error-box" : "notice-box"}>{cat.message}</div>}
        <div className="inv-bar">
          <div className={`inv-listen${focusLost ? " off" : ""}`}>
            <b>{focusLost ? "לא מאזין" : "מוכן לסריקה"}</b>
            <span className="inv-partial" dir="ltr">
              {testInfo.partial}
            </span>
          </div>
        </div>
        {scans.length > 0 && (
          <p className="inv-status-line">
            {scans.length} סריקות · ממוצע {avgMs} מ״ש בין תווים · {scans.filter((e) => e.ev!.end === "suffix").length} עם סיומת
            <button type="button" className="btn-link" onClick={() => setLog([])}>
              נקה
            </button>
          </p>
        )}
        <div className="inv-rows">
          {log.map((e, i) => {
            if (e.reject !== undefined)
              return (
                <div key={i} className="inv-item inv-item-unknown">
                  <div className="inv-item-main">
                    <b>נזרק: רצף חלקי בלי סיום</b>
                    <small dir="ltr">{e.reject}</small>
                  </div>
                </div>
              );
            const ev = e.ev!;
            const m = cat.catalog ? matchBarcode(cat.catalog, ev.code) : null;
            return (
              <div key={i} className="inv-item">
                <div className="inv-item-main">
                  <b dir="ltr">{ev.code}</b>
                  <small>
                    {ev.code.length} תווים
                    {ev.code.length === 13 ? (eanValid(ev.code) ? " · ספרת ביקורת תקינה" : " · ספרת ביקורת לא תקינה") : ""} · {ev.lastAt - ev.firstAt} מ״ש מהתו
                    הראשון לאחרון · {ev.end === "suffix" ? "הגיעה סיומת (Enter/Tab)" : "בלי סיומת, נקלט אחרי שנייה"} ·{" "}
                    {ev.channel === "key" ? "הקשות" : "טקסט מוזרק"}
                  </small>
                  <small>
                    {!m
                      ? "רשימת הפריטים לא נטענה"
                      : m.kind === "one"
                        ? `${m.item[1] ?? ""}${m.item[5] !== "active" ? ` (${STATUS_LABEL[m.item[5]]})` : ""}`
                        : m.kind === "many"
                          ? `משותף ל-${m.items.length} פריטים`
                          : "לא נמצא ברשימה"}
                  </small>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {focusLost && (
        <button type="button" className="inv-lost" onClick={regainFocus}>
          הסריקה מושהית
          <small>גע כאן כדי להמשיך לסרוק</small>
        </button>
      )}
    </div>
  );
}
