/**
 * A single, replaceable toast at the bottom of the screen (top on mobile).
 * Text goes in via textContent only, so callers may pass place names as-is.
 */
export function createToast(el) {
  let timer;

  function hide() {
    clearTimeout(timer);
    el.hidden = true;
    el.replaceChildren();
  }

  function show(message, { color, action, duration = 5000 } = {}) {
    clearTimeout(timer);
    el.replaceChildren();

    const msg = document.createElement("span");
    msg.className = "toast-msg";
    if (color) {
      const dot = document.createElement("i");
      dot.style.setProperty("--c", color);
      msg.appendChild(dot);
    }
    msg.appendChild(document.createTextNode(message));
    el.appendChild(msg);

    if (action) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = action.label;
      btn.addEventListener("click", () => {
        hide();
        action.onClick();
      });
      el.appendChild(btn);
    }

    el.hidden = false;
    if (duration) timer = setTimeout(hide, duration);
  }

  return { show, hide };
}
