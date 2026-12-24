export function escapeHtml(s: string) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function duration(seconds: number) {
  const s = Math.round(seconds);
  const minutes = Math.floor(s / 60);
  return [Math.floor(minutes / 60), minutes % 60, s % 60]
    .slice(minutes >= 60 ? 0 : 1)
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

export function count(n: number, name: string) {
  return `${n} ${name}${n === 1 ? "" : "s"}`;
}
