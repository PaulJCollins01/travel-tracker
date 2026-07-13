export const LEVELS = ["country", "region", "city", "attraction"];
export const STATUSES = ["lived", "visited", "want"];

const COLORS = {
  lived: "#2a78d6",
  visited: "#1baf7a",
  want: "#eda100",
};

const LABELS = {
  lived: "Lived",
  visited: "Visited",
  want: "Want to go",
};

// Attractions cannot be "lived" in.
const STATUSES_BY_LEVEL = {
  country: STATUSES,
  region: STATUSES,
  city: STATUSES,
  attraction: ["visited", "want"],
};

export function statusesFor(level) {
  return STATUSES_BY_LEVEL[level] ?? [];
}

export function colorFor(status) {
  return COLORS[status] ?? null;
}

export function statusLabel(status) {
  return LABELS[status] ?? "Unmarked";
}
