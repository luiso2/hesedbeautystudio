import { attachGiftCardMotion } from "./gift-card-motion.js";

// Short, progressive enhancements: content is visible even without animation.
export function initSiteMotion() {
  const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
  const running = new Set();
  const seen = new WeakSet();
  let observer;
  let stopCard;
  let activeSection;
  let disposed = false;
  const nav = document.querySelector("#nav");
  const sections = [...document.querySelectorAll("#servicios, #maria, #resultados, #gift-cards, #faq")];
  const links = [...document.querySelectorAll(".nav__links a, .menu__links a")];
  let frame = 0;
  let positions = [];
  let layoutChanged = true;
  function updateNavigation() {
    frame = 0;
    if (!nav) return;
    const y = window.scrollY;
    if (layoutChanged) {
      const offset = nav.offsetHeight + 100;
      positions = sections.map(section => ({
        id: section.id,
        start: section.getBoundingClientRect().top + y - offset,
      }));
      layoutChanged = false;
    }
    let current = null;
    for (const section of positions) {
      if (y >= section.start) current = section.id;
    }
    nav.classList.toggle("is-scrolled", y > 20);
    if (activeSection === current) return;
    activeSection = current;
    links.forEach((link) => {
      if (link.getAttribute("href") === `#${current}`) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    });
  }
  const queueNavigation = () => {
    if (!frame) frame = requestAnimationFrame(updateNavigation);
  };
  window.addEventListener("scroll", queueNavigation, { passive: true });
  function invalidateLayout() {
    layoutChanged = true;
    queueNavigation();
  }
  // Opening a service list or an FAQ can move every following anchor.
  const layoutObserver = new ResizeObserver(invalidateLayout);
  document.querySelectorAll("#nav, #top > section").forEach(element => layoutObserver.observe(element));
  window.addEventListener("resize", invalidateLayout);
  updateNavigation();

  function animate(element, frames, options = {}) {
    if (!element || preference.matches || !element.animate || disposed) return null;
    const animation = element.animate(frames, {
      duration: 700, easing: "cubic-bezier(.22,1,.36,1)", ...options,
    });
    running.add(animation);
    const finish = () => { running.delete(animation); animation.cancel(); };
    animation.finished.then(finish, finish);
    return animation;
  }

  function reveal(element, delay = 0) {
    animate(element, [
      { opacity: .55, translate: "0 19px" },
      { opacity: 1, translate: "0 0" },
    ], { duration: 680, delay, fill: "backwards" });
    animate(element.querySelector(".eyebrow .line, .hero__eyebrow .line"), [
      { transform: "scaleX(.18)", transformOrigin: "left" },
      { transform: "scaleX(1)", transformOrigin: "left" },
    ], { duration: 720, delay, fill: "backwards" });
  }

  function observe() {
    if (preference.matches || disposed) return;
    stopCard = attachGiftCardMotion(document.querySelector(".gift-card-stage"));
    if (!("IntersectionObserver" in window)) return;
    observer = new IntersectionObserver((entries) => {
      let previous;
      let delay = 0;
      entries.forEach((entry) => {
        if (!entry.isIntersecting || seen.has(entry.target)) return;
        seen.add(entry.target);
        observer.unobserve(entry.target);
        // Skip elements already in view after deep links or restored navigation.
        if (entry.boundingClientRect.top < innerHeight * .3) return;
        const sameRow = previous && entry.target.parentElement === previous.target.parentElement
          && Math.abs(entry.boundingClientRect.top - previous.boundingClientRect.top) < 2;
        delay = sameRow ? Math.min(delay + 55, 165) : 0;
        reveal(entry.target, delay);
        previous = entry;
      });
    }, { rootMargin: "0px 0px -2% 0px" });
    document.querySelectorAll(
      ".section-head, .category-choice, .panel .card, .about__media, .about__text, .ritual__head, .step, .results__minimal, .gifts__intro > h2, .gift-form, .faq__head, .accordion, .book .title-xxl, .book__actions",
    ).forEach((element) => observer.observe(element));
  }

  // The promotion covers the opening. Time the entrance to dismissal, when
  // visitors can actually see the portrait and choose a treatment.
  function introduceStudio() {
    if (window.scrollY > 32 || preference.matches) return;
    document.querySelectorAll(
      ".hero__eyebrow, .hero__title, .hero__lead, .hero__actions, .hero__care",
    ).forEach((element, index) => reveal(element, index * 45));
    animate(document.querySelector(".hero__portrait"), [
      { opacity: .8, translate: "0 14px" }, { opacity: 1, translate: "0 0" },
    ], { duration: 900 });
  }
  const offer = document.getElementById("studio-offer");
  if (offer?.showModal) offer.addEventListener("close", introduceStudio, { once: true });
  else introduceStudio();
  observe();
  preference.addEventListener("change", () => {
    stopCard?.();
    observer?.disconnect();
    running.forEach((animation) => animation.cancel());
    running.clear();
    if (!preference.matches) observe();
  });
  window.addEventListener("pagehide", () => {
    cancelAnimationFrame(frame);
    frame = 0;
    stopCard?.();
    observer?.disconnect();
    running.forEach((animation) => animation.cancel());
    running.clear();
    disposed = true;
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) { disposed = false; observe(); invalidateLayout(); }
  });
  return {
    modal(element) {
      animate(element, [{ opacity: .4, translate: "0 14px" }, { opacity: 1, translate: "0 0" }],
        { duration: 350 });
    },
  };
}
