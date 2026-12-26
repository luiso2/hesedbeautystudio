(() => {
  const chat = document.querySelector(".wa-float");
  if (!chat) return;

  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const bubble = chat.querySelector(".wa-bubble");
  const editing = "input, textarea, select, [contenteditable]";
  const displayMs = 4800;
  const pauseMs = 2000;
  let timer, settle;

  // Measure once after scrolling, not on every frame of the wood therapy film.
  // Offsets ignore our own transform, so a second measurement never doubles the lift.
  function position() {
    const size = chat.offsetHeight;
    if (!size) return;
    const bottom = chat.offsetTop + size;
    const right = chat.offsetLeft + size;
    const controls = document.querySelectorAll(
      "main :is(button, a, input, select, textarea, summary), footer a, .wood-notes, .pick-copy, .picks-disclosure"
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
    const compact = lift > innerHeight * .38;
    chat.classList.toggle("is-compact", compact);
    const shift = compact ? liftFor(size) : lift;
    chat.style.setProperty("--wa-lift", Math.min(shift, Math.max(0, bottom - size - 90)) + "px");
  }

  function stop() {
    clearTimeout(timer);
    chat.classList.remove("is-inviting");
  }
  function invite() {
    if (document.hidden || !chat.offsetHeight || document.activeElement?.matches(editing)) return;
    position();
    chat.classList.add("is-inviting");
    timer = setTimeout(() => {
      chat.classList.remove("is-inviting");
      if (!reduced.matches) timer = setTimeout(invite, pauseMs);
    }, displayMs);
  }
  function start() {
    stop();
    if (!document.hidden && chat.offsetHeight) timer = setTimeout(invite, 200);
  }

  // Scrolling repositions the button without interrupting the invitation cycle.
  window.addEventListener("scroll", () => {
    clearTimeout(settle);
    settle = setTimeout(position, 125);
  }, { passive: true });
  if ("ResizeObserver" in window) {
    new ResizeObserver(position).observe(document.body);
    // Dialogs and the mobile menu hide the entire link until they close.
    new ResizeObserver(start).observe(chat);
  }
  window.addEventListener("resize", position);
  window.addEventListener("pageshow", start);
  window.addEventListener("pagehide", stop);
  document.addEventListener("close", start, true);
  document.addEventListener("focusin", event => {
    if (event.target.matches(editing)) stop();
  });
  document.addEventListener("focusout", event => {
    if (event.target.matches(editing)) start();
  });
  document.addEventListener("visibilitychange", start);
  document.addEventListener("keydown", event => { if (event.key === "Escape") stop(); });
  reduced.addEventListener("change", start);
})();
