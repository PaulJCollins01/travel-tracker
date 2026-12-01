/**
 * Mobile bottom sheet for the side panel (Apple/Google Maps style): three snap
 * points — "peek" (title, search, tabs), "half" and "full" — reached by
 * dragging the top of the panel or tapping the handle. On wide screens the
 * panel is a static floating card and every method here is a no-op.
 */
const MOBILE = "(max-width: 720px)";

export function createSheet({ panel, grip, handle, onChange = () => {} }) {
  const mq = matchMedia(MOBILE);
  let state = "half";
  let offset = 0; // current translateY in px

  const height = () => panel.getBoundingClientRect().height;
  function offsets() {
    const h = height();
    const peekVisible = grip.getBoundingClientRect().height;
    return {
      full: 0,
      half: Math.max(0, h - Math.round(window.innerHeight * 0.5)),
      peek: Math.max(0, h - peekVisible),
    };
  }

  function apply(px) {
    offset = px;
    panel.style.setProperty("--sheet-y", `${px}px`);
  }

  function snap(name) {
    if (!mq.matches) return;
    state = name;
    apply(offsets()[name]);
    panel.dataset.sheet = name;
    onChange(name);
  }

  // Visible height of the sheet: how much of the map's bottom edge it covers.
  function coveredBottom() {
    if (!mq.matches) return 0;
    return Math.max(0, height() - offsets()[state]);
  }

  // --- dragging -----------------------------------------------------------
  let drag = null;
  grip.addEventListener("pointerdown", (e) => {
    if (!mq.matches) return;
    // Let taps on real controls (search box, tabs, buttons) behave normally;
    // only the handle and the empty header area start a drag.
    if (e.target.closest("input, [role=tab], [role=radio], .sync-status button")) return;
    drag = { y: e.clientY, start: offset, t: e.timeStamp, moved: false, id: e.pointerId };
  });

  window.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.abs(dy) < 6) return;
    if (!drag.moved) {
      drag.moved = true;
      panel.classList.add("is-dragging");
      grip.setPointerCapture?.(e.pointerId);
    }
    const o = offsets();
    apply(Math.min(o.peek, Math.max(0, drag.start + dy)));
  });

  function endDrag(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    panel.classList.remove("is-dragging");
    if (!d.moved) return; // a tap — the handle's click handler deals with it

    // Pick the nearest snap point, biased by flick direction/speed.
    const velocity = (e.clientY - d.y) / Math.max(1, e.timeStamp - d.t); // px/ms
    const projected = offset + velocity * 180;
    const o = offsets();
    const order = ["full", "half", "peek"];
    const nearest = order.reduce((best, k) =>
      Math.abs(o[k] - projected) < Math.abs(o[best] - projected) ? k : best
    );
    snap(nearest);
  }
  window.addEventListener("pointerup", endDrag);
  window.addEventListener("pointercancel", endDrag);

  handle.addEventListener("click", () => {
    snap(state === "peek" ? "half" : state === "half" ? "full" : "peek");
  });

  // Re-measure on rotation/resize and when crossing the breakpoint.
  window.addEventListener("resize", () => {
    if (mq.matches) snap(state);
  });
  mq.addEventListener("change", () => {
    if (mq.matches) snap(state);
    else panel.style.removeProperty("--sheet-y");
  });

  if (mq.matches) snap(state);

  return {
    snap,
    coveredBottom,
    isMobile: () => mq.matches,
    get state() {
      return state;
    },
  };
}
