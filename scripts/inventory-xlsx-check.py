"""Reads back the test Excel written by inventory-client-test.mjs and checks it
the way Hashavshevet will read it: item key as text, a real date, numbers as
numbers, sums right, unknown barcodes only in their own sheet.

    node --experimental-strip-types scripts/inventory-client-test.mjs /tmp/t.xlsx
    python3 scripts/inventory-xlsx-check.py /tmp/t.xlsx
"""
import datetime
import sys

import openpyxl

wb = openpyxl.load_workbook(sys.argv[1])
assert wb.sheetnames == ["ספירה", "פירוט אזורים", "לא מזוהים"], wb.sheetnames
ws = wb["ספירה"]
rows = list(ws.iter_rows(values_only=True))
assert rows[0] == ("תאריך הספירה", "מחסן", "מפתח פריט", "שם פריט", "כמות"), rows[0]
body = rows[1:]
assert len(body) == 2, body
for date, wh, key, name, qty in body:
    assert isinstance(date, datetime.datetime) and date.date() == datetime.date(2026, 12, 21), date
    assert wh == 1 and isinstance(wh, int), wh
    assert isinstance(key, str), key
    assert isinstance(qty, (int, float)), qty
assert body[0][2] == "00123" and body[0][4] == 13.5, body[0]
assert body[1][2] == "T-777-A" and abs(body[1][4] - 1.234) < 1e-9, body[1]
assert body[1][3] == "שם בחשבשבת", body[1]
assert ws["A2"].number_format == "dd/mm/yyyy", ws["A2"].number_format
assert ws["C2"].data_type == "s", ws["C2"].data_type
assert ws.sheet_view.rightToLeft
zones = list(wb["פירוט אזורים"].iter_rows(values_only=True))[1:]
assert sum(r[4] for r in zones) == 13.5 + 1.234, zones
unknown = list(wb["לא מזוהים"].iter_rows(values_only=True))[1:]
assert unknown == [("3", "1234567890128", 2, 2, "כרית אפור", "סופר א")], unknown
assert all(r[2] is not None for r in body)
print("inventory xlsx check: passed")
