(() => {
  const en = document.documentElement.lang === "en";
  const tools = document.querySelector(".picks-tools");
  const filters = [...tools.querySelectorAll("[data-filter]")];
  const search = tools.querySelector("input");
  const savedButton = tools.querySelector(".picks-saved");
  const status = document.querySelector(".picks-count");
  const empty = document.querySelector(".picks-empty");
  const key = "maria-hesed.saved-products";
  const clean = text => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  let saved = new Set();
  try {
    const ids = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(ids)) saved = new Set(ids);
  } catch { /* Keep the selection in memory when storage is disabled. */ }
  let group = "all";
  let savedOnly = false;
  const entries = [...document.querySelectorAll(".pick")].map(card => {
    const button = card.querySelector(".pick-save");
    const text = [".pick-brand", ".pick-name", ".pick-detail"].map(selector => card.querySelector(selector).textContent);
    const keywords = clean(text.join(" "));
    button.hidden = false;
    button.addEventListener("click", () => {
      if (saved.has(card.id)) saved.delete(card.id);
      else saved.add(card.id);
      try { localStorage.setItem(key, JSON.stringify([...saved])); } catch {}
      render();
      if (card.hidden) savedButton.focus({ preventScroll: true });
    });
    return { card, keywords, button };
  });

  function render() {
    const query = clean(search.value).split(" ");
    let matches = 0;
    let totalSaved = 0;
    for (const { card, keywords, button } of entries) {
      const liked = saved.has(card.id);
      if (liked) totalSaved++;
      button.setAttribute("aria-pressed", String(liked));
      card.hidden = (group !== "all" && card.dataset.group !== group)
        || (savedOnly && !liked) || !query.every(term => keywords.includes(term));
      if (!card.hidden) matches++;
    }
    for (const filter of filters) filter.setAttribute("aria-pressed", String(filter.dataset.filter === group && !savedOnly));
    savedButton.setAttribute("aria-pressed", String(savedOnly));
    savedButton.querySelector("span").textContent = totalSaved;
    savedButton.setAttribute("aria-label", (en ? "Saved products" : "Productos guardados") + " (" + totalSaved + ")");
    const noun = en ? "product" : "producto";
    const label = savedOnly ? (en ? "Saved" : "Guardados") + " · " : "";
    status.textContent = label + matches + " " + noun + (matches === 1 ? "" : "s");
    empty.hidden = matches !== 0;
    if (!matches) {
      empty.querySelector("h2").textContent = savedOnly && !totalSaved
        ? (en ? "Tap the heart to save a product." : "Toca el corazón para guardar un producto.")
        : (en ? "No matching products." : "No encontramos productos con esa búsqueda.");
    }
    window.dispatchEvent(new Event("resize"));
  }

  function showResults() {
    render();
    const catalog = tools.parentElement;
    if (catalog.getBoundingClientRect().top < 0) catalog.scrollIntoView({ block: "start" });
  }
  for (const filter of filters) filter.addEventListener("click", () => {
    group = filter.dataset.filter;
    savedOnly = false;
    showResults();
    filter.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  savedButton.addEventListener("click", () => {
    savedOnly = !savedOnly;
    group = "all";
    search.value = "";
    showResults();
  });
  search.addEventListener("input", showResults);
  empty.querySelector("button").addEventListener("click", () => {
    search.value = "";
    filters[0].click();
    filters[0].focus({ preventScroll: true });
  });
  tools.hidden = false;
  render();
})();
