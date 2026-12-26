(() => {
  const chat = document.querySelector(".wa-float");
  if (!chat) return;

  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const bubble = chat.querySelector(".wa-bubble");
  const editing = "input, textarea, select, [contenteditable]";
  let next, collapse, settle;
  let lastY = window.scrollY;
  let lastInvite = -Infinity;

  // Measure once after scrolling, not on every frame of the wood therapy film.
  // Offsets ignore our own transform, so a second measurement never doubles the lift.
  function position() {
    const size = chat.offsetHeight;
    if (!size) return;
    const bottom = chat.offsetTop + size;
    const right = chat.offsetLeft + size;
    const controls = document.querySelectorAll(
      "main :is(button, a, input, select, textarea, summary), footer a, .wood-notes"
    );
    const nearby = Array.from(controls, el => el.getBoundingClientRect())
      .filter(r => r.width && r.left < right && r.top < bottom + 10 && r.bottom > innerHeight / 2)
      .sort((a, b) => b.top - a.top);
    function liftFor(width) {
      let y = bottom;
      for (const rect of nearby) {
        if (rect.right > right - width && rect.bottom > y - size - 10) {
          y = Math.min(y, rect.top - 12);
        }
      }
      return Math.ceil(bottom - y);
    }
    const lift = liftFor(size + Math.max(185, bubble.offsetWidth + 14));
    // In dense forms prioritize the icon and keep the invitation out of the way.
    const compact = lift > innerHeight * .33;
    chat.classList.toggle("is-compact", compact);
    const shift = compact ? liftFor(size) : lift;
    chat.style.setProperty("--wa-lift", Math.min(shift, Math.max(0, bottom - size - 90)) + "px");
  }

  function stop() {
    clearTimeout(next);
    clearTimeout(collapse);
    chat.classList.remove("is-inviting");
  }
  function schedule(delay) {
    clearTimeout(next);
    next = setTimeout(invite, delay);
  }
  function invite() {
    if (document.hidden || !chat.offsetHeight || document.activeElement?.matches(editing)) return;
    position();
    lastY = window.scrollY;
    lastInvite = performance.now();
    clearTimeout(collapse);
    chat.classList.add("is-inviting");
    collapse = setTimeout(() => {
      stop();
      if (!reduced.matches && !document.body.classList.contains("booking-page")) schedule(10500);
    }, 7200);
  }
  function onScroll() {
    clearTimeout(settle);
    settle = setTimeout(position, 125);
    if (Math.abs(window.scrollY - lastY) < innerHeight * .45) return;
    if (chat.classList.contains("is-inviting")) stop();
    if (!reduced.matches) schedule(Math.max(550, lastInvite + 9500 - performance.now()));
  }

  if ("ResizeObserver" in window) new ResizeObserver(position).observe(document.body);
  window.addEventListener("resize", position);
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("pageshow", () => { position(); schedule(650); });
  window.addEventListener("pagehide", stop);
  document.addEventListener("close", () => { position(); schedule(460); }, true);
  document.addEventListener("focusin", event => {
    if (event.target.matches(editing)) stop();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop();
    else schedule(650);
  });
  document.addEventListener("keydown", event => { if (event.key === "Escape") stop(); });
  reduced.addEventListener("change", stop);
})();
