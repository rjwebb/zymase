// Shared 24px line icons. Adjacent text or the control supplies the accessible name.
const paths = {
  repo: "M6 18a2 2 0 0 0 0 4h13V2H6a2 2 0 0 0-2 2v16m2-2h13M8 6v6l2-1.5L12 12V6z",
  bundles: "M3 4h18v16H3zM9 4v16M15 4v16",
  merged:
    "M8 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0 0v8m0 0a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm0-8c0 6 9 2 9 8m0 0a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  archived: "M3 4h18v4H3zM5 8v12h14V8m-9 4h4",
  log: "M3 12a9 9 0 1 0 2.6-6.4L3 8m0-5v5h5m4-1v5l3 2",
  jobs: "M2 12h5l3-9 4 18 3-9h5",
  down: "m6 9 6 6 6-6",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6",
  refresh: "M20 10a8 8 0 0 0-14-4L4 9m0-6v6h6m-6 5a8 8 0 0 0 14 4l2-3m0 6v-6h-6",
  plus: "M5 12h14M12 5v14",
  ideas: "M9 17c0-4-4-4-4-9a7 7 0 0 1 14 0c0 5-4 5-4 9zM10 21h4",
  drafting: "m15 5 4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z",
  toBuild: "M9 5H5v16h14V5h-4M9 3h6v4H9zM9 14l2 2 4-5",
  building: "m3 5 2-2 16 16-2 2zM14 8l4-5 3 3-5 4M8 14l-5 5 2 2 5-5",
  toMerge:
    "M6 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm0 0v8m0 0a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Zm12 0a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Zm0 0V9q0-3-3-3h-3m3-3-3 3 3 3",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2",
  arrow: "M4 12h15m-6-6 6 6-6 6",
  external: "M6 18 18 6M7 6h11v11",
  file: "M5 3h9l5 5v13H5zM14 3v5h5M9 12h6m-6 4h4",
};

export function Icon({ name, size = 16 }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
