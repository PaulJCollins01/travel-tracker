import { createStore } from "./store.js";
import { createLocalAdapter } from "./adapters/local.js";
import { createMap } from "./map.js";

const store = createStore(createLocalAdapter());
await store.load();

// `map` is needed by the list view in Task 9 (fly-to), so keep it in scope.
const { map, loadCountries } = createMap({ el: document.getElementById("map"), store });
await loadCountries();

// Persist shortly after the last change, so marking five countries is one write.
let timer;
store.subscribe(() => {
  clearTimeout(timer);
  timer = setTimeout(() => store.flush().catch(console.error), 1000);
});
