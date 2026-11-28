"use client";

/** "Check all / Clear all" buttons for the checkboxes inside the nearest element with data-checkgroup. */
export default function CheckAll({ group }: { group: string }) {
  const set = (on: boolean) => {
    document
      .querySelectorAll<HTMLInputElement>(`[data-checkgroup="${group}"] input[type=checkbox]`)
      .forEach((c) => (c.checked = on));
  };
  return (
    <span className="inline">
      <button type="button" className="x" onClick={() => set(true)}>Check all</button>
      <button type="button" className="x" onClick={() => set(false)}>Clear all</button>
    </span>
  );
}
