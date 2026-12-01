"use client";

import { useState } from "react";

/** Fills the dates box with N weekly dates from a first date (e.g. 6 Mondays). */
export default function WeeklyFill({ target }: { target: string }) {
  const [first, setFirst] = useState("");
  const [count, setCount] = useState(6);
  const fill = () => {
    const box = document.getElementById(target) as HTMLTextAreaElement | null;
    if (!box || !first) return;
    const [y, m, d] = first.split("-").map(Number);
    const out: string[] = [];
    for (let i = 0; i < count; i++) {
      const dt = new Date(Date.UTC(y, m - 1, d + 7 * i, 12));
      out.push(`${dt.getUTCMonth() + 1}/${dt.getUTCDate()}/${String(dt.getUTCFullYear()).slice(2)}`);
    }
    box.value = [box.value.trim(), out.join(", ")].filter(Boolean).join(", ");
    box.focus();
  };
  return (
    <div className="inline" style={{ marginTop: 6 }}>
      <span className="small">Weekly:</span>
      <input type="date" value={first} onChange={(e) => setFirst(e.target.value)} aria-label="First date" style={{ minHeight: 36, padding: "4px 8px", fontSize: 14 }} />
      <span className="small">×</span>
      <input type="number" min={1} max={20} value={count} onChange={(e) => setCount(Math.max(1, Math.min(20, +e.target.value || 1)))} aria-label="Number of weeks" style={{ width: 64, minHeight: 36, padding: "4px 8px", fontSize: 14 }} />
      <button type="button" className="x" onClick={fill}>Add weekly dates</button>
    </div>
  );
}
