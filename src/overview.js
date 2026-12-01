import { colorFor, STATUSES, statusLabel } from "./colors.js";
import { computeStats, formatPercent, formatArea } from "./stats.js";

// Ring geometry: r = 38 in a 0..84 viewBox → circumference 2πr.
const R = 38;
const CIRC = 2 * Math.PI * R;

// Progress ring split into lived / visited arcs, sized as a share of all
// countries on the map.
function ringSvg(byStatus, total) {
  let offset = 0;
  const segs = ["lived", "visited"]
    .map((s) => {
      const len = total ? (byStatus[s] / total) * CIRC : 0;
      const seg = `<circle class="ring-seg" cx="42" cy="42" r="${R}" stroke="${colorFor(s)}"
        stroke-dasharray="${len} ${CIRC - len}" stroke-dashoffset="${-offset}" />`;
      offset += len;
      return seg;
    })
    .join("");
  return `<svg viewBox="0 0 84 84" aria-hidden="true">
      <circle class="ring-track" cx="42" cy="42" r="${R}" />${segs}
    </svg>`;
}

function stack(counts, total) {
  // A bar with lived/visited/want segments; the remainder is the empty track.
  const parts = STATUSES.filter((s) => counts[s] > 0)
    .map((s) => `<i style="--c:${colorFor(s)}; flex-grow:${counts[s]}"></i>`)
    .join("");
  const rest = Math.max(0, total - STATUSES.reduce((n, s) => n + counts[s], 0));
  return `<div class="stack">${parts}<i style="--c:transparent; flex-grow:${rest}"></i></div>`;
}

/**
 * The "Overview" tab: headline numbers and progress, the first thing a travel
 * tracker should show. Everything rendered here is numbers or fixed labels —
 * no place names — so there's nothing attacker-shaped to escape.
 */
export function createOverview({ el, store, continents, areas, onOpenList }) {
  function render() {
    const s = computeStats(store.getAll(), continents, areas);
    const c = s.byLevel.country;

    const tile = (num, of, label, filter) =>
      `<button type="button" class="tile" data-filter='${JSON.stringify(filter)}'>
        <span class="tile-num">${num}${of ? `<span> / ${of}</span>` : ""}</span>
        <span class="tile-label">${label}</span>
      </button>`;

    el.innerHTML = `
      <div class="hero">
        <div class="ring">${ringSvg(c, s.countries.total)}
          <div class="ring-label">${formatPercent(s.countries.percent)}</div>
        </div>
        <div>
          <div class="hero-num">${s.countries.been}<span> / ${s.countries.total}</span></div>
          <div class="hero-label">countries &amp; territories visited or lived in</div>
        </div>
      </div>

      ${
        s.totalMarked === 0
          ? `<div class="empty"><strong>Start your map</strong>Click any country to mark it as lived, visited or on your bucket list.</div>`
          : ""
      }

      <div class="area-card">
        <div class="area-top">
          <span class="area-label">Land area covered</span>
          <span class="area-pct">${formatPercent(s.area.percent)}</span>
        </div>
        <div class="area-bar"><i style="width:${Math.min(100, s.area.percent)}%"></i></div>
        <div class="area-sub">${formatArea(s.area.been)} of ${formatArea(s.area.total)} of the world's land</div>
      </div>

      <div class="tiles">
        <div class="tile">
          <span class="tile-num">${s.continentsBeen}<span> / 7</span></span>
          <span class="tile-label">Continents</span>
        </div>
        ${tile(s.byLevel.region.been, null, "Regions visited", { level: "region" })}
        ${tile(s.byLevel.city.been, null, "Cities visited", { level: "city" })}
        ${tile(s.bucketList, null, "On your bucket list", { status: "want" })}
      </div>

      <h3 class="stats-h">Countries</h3>
      ${stack(c, s.countries.total)}
      <ul class="stack-legend">
        ${STATUSES.map(
          (st) => `<li><i style="--c:${colorFor(st)}"></i><b>${c[st]}</b> ${statusLabel(st)}</li>`
        ).join("")}
      </ul>

      <h3 class="stats-h">By continent</h3>
      <ul class="continents">
        ${s.continents
          .map(
            (k) => `
          <li class="${k.been ? "" : "is-zero"}">
            <span class="c-name">${k.name}</span>
            <span class="c-count"><b>${k.been}</b> / ${k.total}</span>
            ${stack(k, k.total)}
          </li>`
          )
          .join("")}
      </ul>

    `;

    el.querySelectorAll("button.tile").forEach((b) => {
      b.addEventListener("click", () => onOpenList?.(JSON.parse(b.dataset.filter)));
    });
  }

  store.subscribe(render);
  render();
  return { refresh: render };
}
