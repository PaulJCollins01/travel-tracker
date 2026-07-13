const ENTITIES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * Place names come from Nominatim — arbitrary strings from the internet — and
 * this page holds a GitHub token in localStorage. Any name that reaches innerHTML
 * MUST come through here.
 */
export function escapeHtml(value) {
  if (value == null) return "";
  return String(value).replace(/[&<>"']/g, (c) => ENTITIES[c]);
}
