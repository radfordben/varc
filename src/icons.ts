// A single stroke weight keeps the navigation and data labels legible on phones.
const paths = {
  sound: "M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8M19 5q7 7 0 14",
  pulse: "M2 12h5l3-8 4 16 3-8h5",
  pause: "M8 5v14m8-14v14",
  next: "M5 12h14m-6-6 6 6-6 6",
  watch: "M8 6l1-4h6l1 4M8 18l1 4h6l1-4M6 6h12v12H6zM12 9v3l2 1",

  book: "M12 6Q7 3 2 5v15q5-2 10 0 5-2 10 0V5q-5-2-10 1v14",
  check: "M3 12l6 6L21 5",
  ski: "M2 19 10 5l4 7 3-5 6 12H2Zm5-8 3 2 2-3",
  friends:
    "M15 21v-2a6 6 0 0 0-12 0v2m18 0v-2a5 5 0 0 0-4-5M9 11a4 4 0 1 0 0-8 4 4 0 1 0 0 8m7-8a4 4 0 0 1 0 8",
  video: "M4 5h10q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2Zm12 5 6-4v12l-6-4",
  import: "M12 16V3m-5 5 5-5 5 5M3 15v4q0 2 2 2h14q2 0 2-2v-4",
  play: "M9 8v8l7-4-7-4M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0",
  record: "M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0M8 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0",
  gps: "M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0M12 4V1m0 22v-3M1 12h3m16 0h3M10 12h4m-2-2v4",
  route:
    "M3 6a3 3 0 1 0 6 0 3 3 0 1 0-6 0M15 18a3 3 0 1 0 6 0 3 3 0 1 0-6 0M9 6h8a3 3 0 1 1 0 6H7a3 3 0 1 0 0 6h8",
  timer: "M3 14a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 9v5l3 2M9 2h6m-3 0v3",
  download: "M12 3v13m-5-5 5 5 5-5M3 17v2q0 2 2 2h14q2 0 2-2v-2",
  lift: "M2 9 22 2M12 6v7m-7-2v6h13l2-3M6 21h13l3-2M10 17v4m6-4v4",
  speed: "M3 18a10 10 0 1 1 18 0H3Zm8-3 6-7",
  info: "M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0M12 11v5m0-9v.5",
};
export function icon(name: keyof typeof paths) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" class="icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
}
