import { anatomyCues, filmTime, scrollPosition } from './wood-anatomy-track.js';

export function initWoodTherapyScroll(chapter) {
  const video = chapter.querySelector("video");
  const stage = chapter.querySelector("figure");
  const screen = chapter.querySelector(".wood-screen");
  const cutawaySources = [...chapter.querySelectorAll("source[data-still-media]")].map(source => ({
    source, defaultMedia: source.media,
  }));
  function useCutaway(open) {
    for (const { source, defaultMedia } of cutawaySources) {
      source.media = open ? source.dataset.stillMedia : defaultMedia;
    }
  }
  const desktop = matchMedia("(min-width: 761px) and (orientation: landscape) and (any-pointer: fine)");
  const panoramic = matchMedia("(min-width: 761px) and (min-aspect-ratio: 43/20) and (any-pointer: fine)");
  const portrait = matchMedia("(orientation: portrait)");
  const unsupportedUhd = new Set();
  let panoramaFailed = false;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  // The opening contains only the original footage. The divider opens after it.
  const introEnd = 1.625;
  let introFinished = false;
  let startingIntro = false;
  const finalCue = anatomyCues[anatomyCues.length - 1].start;
  const scrubEnd = 17 - 1 / 24;
  const scrubDistance = scrollPosition(scrubEnd) - scrollPosition(introEnd);
  const catalogStart = 16.9;
  const catalogEnd = 19.95;
  const navigation = document.querySelector("#nav");
  const offer = document.getElementById("studio-offer");
  let finale = null;
  let catalogOrigin = null;
  let joinTime = catalogStart;
  let released = false;
  let previousY = window.scrollY;
  let nearby = false;
  let frame = 0;
  const fps = 24;
  let following = false;
  let previousTarget = 0;
  let lastForwardMove = 0;
  let rateSetAt = 0;
  let advancedAt = 0;
  let sampledTime = 0;
  let playDenied = false;
  let frameCallback = 0;
  let lastScrollAt = 0;
  let stageHeight, screenWidth, screenHeight, chapterTop, chapterHeight;
  // The shot is sticky. Its travel only changes when the opening or the
  // viewport changes size, not every time the decoder presents a frame.
  function measure() {
    stageHeight = stage.offsetHeight;
    screenWidth = screen.clientWidth;
    screenHeight = screen.clientHeight;
    const bounds = chapter.getBoundingClientRect();
    chapterTop = bounds.top + window.scrollY;
    chapterHeight = bounds.height;
    schedule();
  }
  const layout = new ResizeObserver(measure);
  for (const node of [navigation, chapter.previousElementSibling, chapter, stage, screen]) {
    if (node) layout.observe(node);
  }
  measure();

  const progressLine = chapter.querySelector(".wood-progress");
  const notes = [...chapter.querySelectorAll("[data-anatomy]")];
  const pointer = chapter.querySelector(".wood-pointer");
  const focus = pointer.querySelector(".wood-focus");
  const intro = chapter.querySelector(".wood-intro");
  let activePhase = -1;
  const fluidCaptions = [...chapter.querySelectorAll('[data-anatomy="fluid"] span')];
  let activeCue = -1;

  function annotate(time) {
    progressLine.style.transform = `scaleX(${Math.min(1, time / catalogEnd)})`;
    const next = anatomyCues.findIndex(cue => cue.start > time);
    const index = next === -1 ? anatomyCues.length - 1 : next - 1;
    const cue = anatomyCues[index];
    if (index !== activeCue) {
      (notes[activeCue] ?? intro).classList.remove("is-current");
      (notes[index] ?? intro).classList.add("is-current");
      pointer.classList.toggle("is-visible", Boolean(cue?.points));
      activeCue = index;
    }
    if (cue?.phases) {
      const phase = cue.phases.filter(start => time >= start).length - 1;
      if (phase !== activePhase) {
        fluidCaptions.forEach((caption, i) => { caption.hidden = i !== phase; });
        activePhase = phase;
      }
    }
    if (!cue?.points) return;
    const sample = Math.min((time - cue.start) * 4, cue.points.length - 1);
    const first = Math.floor(sample);
    const a = cue.points[first], b = cue.points[Math.min(first + 1, cue.points.length - 1)];
    const at = axis => a[axis] + (b[axis] - a[axis]) * (sample - first);
    // The film is contained inside its own viewport, above the caption band.
    const w = screenWidth, h = screenHeight;
    const tall = video.videoHeight > video.videoWidth;
    const wide = video.videoWidth / video.videoHeight > 2;
    const imageW = Math.min(w, h * video.videoWidth / video.videoHeight);
    const imageH = imageW * video.videoHeight / video.videoWidth;
    const x = (w - imageW) / 2 + imageW * (tall ? at(1) : (1 + at(wide ? 3 : 0)) / 2);
    const y = (h - imageH) / 2 + imageH * (tall ? (1 + at(2)) / 2 : at(2));
    focus.setAttribute("transform", `translate(${x} ${y})`);
  }

  function trackPresentedFrame() {
    if (!nearby || document.hidden || frameCallback || !video.requestVideoFrameCallback) return;
    frameCallback = video.requestVideoFrameCallback((_now, metadata) => {
      frameCallback = 0;
      if (!video.paused || (!video.seeking && Math.abs(metadata.mediaTime - video.currentTime) < 1 / fps)) {
        annotate(metadata.mediaTime);
      }
      trackPresentedFrame();
    });
  }

  function stopFrameTracking() {
    if (frameCallback) video.cancelVideoFrameCallback(frameCallback);
    frameCallback = 0;
  }

  function stopFollowing() {
    if (!following) return;
    following = false;
    video.pause();
    video.playbackRate = 1;
  }

  function stopFinale() {
    if (!finale) return;
    finale = null;
    released = true;
    video.pause();
    stage.classList.remove("is-leaving");
  }

  // Keep the shot at viewport size while the actual catalog moves over it.
  // Derive the overlap from layout so that scrolling back retraces the same seam.
  function joinCatalog(chapterBounds) {
    const joining = chapterBounds.top < 0 && chapterBounds.bottom > 0 &&
      chapterBounds.bottom < stageHeight * 1.38 && !chapter.classList.contains("still");
    chapter.classList.toggle("is-joining", joining);
    if (joining) {
      // A short catalog can expose the following section before the shot has finished.
      stage.style.setProperty("--wood-covered", Math.max(0, stageHeight - chapterBounds.bottom) + "px");
      const opacity = Math.max(0, Math.min(1, 1 - chapterBounds.bottom / (stageHeight * .34)));
      navigation?.style.setProperty("--wood-nav-opacity", opacity.toFixed(3));
      navigation?.classList.toggle("wood-nav-visible", opacity > .5);
    } else {
      navigation?.style.removeProperty("--wood-nav-opacity");
      navigation?.classList.remove("wood-nav-visible");
    }
  }

  function startFinale() {
    stopFollowing();
    const run = { startY: window.scrollY, start: performance.now(), manual: false };
    catalogOrigin = run.startY;
    joinTime = catalogStart;
    finale = run;
    run.from = Math.max(finalCue, video.currentTime);
    video.play().catch(() => {
      if (finale === run) run.manual = true;
    });
    schedule();
  }

  function advanceFinale() {
    const now = performance.now();
    let clockTime = finale.from + (now - finale.start) / 1000;
    // Some mobile browsers accept play() and then suspend decoding.
    if (!finale.manual && clockTime - video.currentTime > 1.25) {
      clockTime = Math.max(finale.from, video.currentTime);
      finale.start = now - (clockTime - finale.from) * 1000;
      finale.manual = true;
      video.pause();
    }
    if (!video.requestVideoFrameCallback && !video.seeking) annotate(video.currentTime);
    const time = finale.manual ? Math.min(video.duration, clockTime) : video.currentTime;
    // Muted playback can be denied in low-power mode. The same clock drives seeking there.
    if (finale.manual && !video.seeking) {
      const target = Math.min(video.duration - 1 / 24, time);
      if (Math.abs(video.currentTime - target) > 1 / 24) video.currentTime = target;
    }
    stage.classList.toggle("is-leaving", time >= 17.5);
    const fraction = Math.max(0, Math.min(1, (time - catalogStart) / (catalogEnd - catalogStart)));
    if (!fraction && !video.ended) { schedule(); return; }
    const goal = chapterTop + chapterHeight;
    const distance = goal - finale.startY;
    const next = finale.startY + distance * fraction * fraction * (3 - 2 * fraction);
    if (next > scrollY + .5) window.scrollTo({ top: next, behavior: "instant" });
    if (video.ended || fraction === 1) {
      stopFinale();
      if (goal > scrollY) window.scrollTo({ top: goal, behavior: "instant" });
      return;
    }
    schedule();
  }

  // A forward gesture can use the decoder's normal playback queue. Reverse
  // gestures and large jumps go straight to a frame in the most recent target.
  function seekFrame(target) {
    const frameIndex = Math.min(Math.round(target * fps), Math.ceil(video.duration * fps) - 1);
    if (Math.floor(video.currentTime * fps) !== frameIndex) {
      video.currentTime = (frameIndex + .1) / fps;
    }
  }

  function scrub(target) {
    const now = performance.now();
    if (target !== previousTarget) {
      lastForwardMove = target > previousTarget ? now : 0;
      previousTarget = target;
    }
    const delta = target - video.currentTime;
    if (delta < -1 / fps || delta > .95 || playDenied || reduced.matches) {
      stopFollowing();
      seekFrame(target);
      return;
    }
    // Keep one or two frames of runway. Otherwise each tiny wheel/touch
    // movement seeks immediately and playback never gets a chance to start.
    if (!following && delta >= 0 && delta < 2 / fps && now - lastForwardMove < 65) {
      schedule();
      return;
    }
    if (delta <= 1 / (2 * fps) || (!following && delta < 2 / fps)) {
      stopFollowing();
      seekFrame(target);
      return;
    }
    if (!following || Math.abs(video.currentTime - sampledTime) > 1 / (2 * fps)) {
      sampledTime = video.currentTime;
      advancedAt = now;
    } else if (now - advancedAt > 320 && delta > 2 / fps) {
      // Some low-power browsers accept play() but never advance the movie.
      playDenied = true;
      stopFollowing();
      seekFrame(target);
      return;
    }
    // Changing playbackRate on every scroll tick can stall a hardware decoder.
    const rate = Math.max(.5, Math.min(3.5, delta * 10));
    if ((!following || now - rateSetAt >= 120) && Math.abs(video.playbackRate - rate) > .12) {
      video.playbackRate = rate;
      rateSetAt = now;
    }
    if (!following) {
      following = true;
      video.play().catch(error => {
        if (error.name === "NotAllowedError" || error.name === "NotSupportedError") playDenied = true;
        if (video.paused) stopFollowing();
        schedule();
      });
    }
    schedule();
  }

  function update() {
    frame = 0;
    if (!nearby || !Number.isFinite(video.duration)) return;
    const y = window.scrollY;
    const reverse = y < previousY - 1;
    if (y !== previousY) lastScrollAt = performance.now();
    previousY = y;
    const bounds = { top: chapterTop - y, bottom: chapterTop + chapterHeight - y };
    joinCatalog(bounds);
    const travel = Math.max(1, chapterHeight - stageHeight);
    const progress = Math.min(1, Math.max(0, -bounds.top / travel));
    if (document.hidden || document.querySelector("dialog[open], .svc-modal.is-open, .menu-open")) {
      stopFollowing();
      stopFinale();
      video.pause();
      return;
    }
    if (reduced.matches) {
      // Scrub the entire film with native scrolling, including its intro and
      // the last stroke as the catalog covers the viewport.
      const covered = Math.min(1, Math.max(0, 1 - bounds.bottom / stageHeight));
      const time = filmTime(scrollPosition(catalogStart) * progress) + (catalogEnd - catalogStart) * covered;
      stage.classList.toggle("is-leaving", time >= 17.5);
      if (!video.seeking) {
        if (!video.requestVideoFrameCallback) annotate(video.currentTime);
        seekFrame(time);
      }
      return;
    }
    let target = filmTime(scrollPosition(introEnd) + progress * scrubDistance);
    if (finale) {
      if (reverse || bounds.bottom < 0) stopFinale();
      else { advanceFinale(); return; }
    }
    if (target < finalCue - .1) {
      released = false;
      catalogOrigin = null;
      joinTime = catalogStart;
    }
    if (released && bounds.bottom <= 1) { stopFollowing(); return; }
    // Native trackpad momentum, touch inertia and anchor navigation own the
    // handoff while the page is moving. Only finish for a stationary viewer.
    if (!released && bounds.bottom < stageHeight - 1) {
      released = true;
      catalogOrigin = chapterTop + travel;
      joinTime = catalogStart;
    }
    if (!released && !reverse && target >= finalCue) {
      if (performance.now() - lastScrollAt < 150) {
        schedule();
      } else if (!video.seeking && video.currentTime >= target - 1 / fps) {
        startFinale();
        return;
      }
    }
    // Retrace the same eased reveal on the way back from the catalog.
    if ((catalogOrigin !== null || chapter.classList.contains("is-joining")) && (released || reverse) && target >= finalCue) {
      const goal = y + bounds.bottom;
      const origin = catalogOrigin ?? y + bounds.top + travel * (scrollPosition(finalCue) - scrollPosition(introEnd)) / scrubDistance;
      if (y >= origin && goal > origin) {
        const fraction = Math.min(1, (y - origin) / (goal - origin));
        const timeFraction = .5 - Math.sin(Math.asin(1 - 2 * fraction) / 3);
        target = joinTime + timeFraction * (catalogEnd - joinTime);
        released = true;
      }
    }
    stage.classList.toggle("is-leaving", target >= 17.5);
    if (video.seeking) return;
    if (!video.requestVideoFrameCallback) annotate(video.currentTime);
    if (!introFinished && bounds.top >= -1) {
      const visibleHeight = Math.max(0, innerHeight - Math.max(0, bounds.top));
      if (visibleHeight < stageHeight * .6) {
        video.pause();
        return;
      }
      if (video.currentTime < introEnd && video.readyState >= 2) {
        if (video.paused && !startingIntro) {
          startingIntro = true;
          video.play().catch(() => { introFinished = true; })
            .finally(() => { startingIntro = false; });
        }
        if (!video.paused) schedule();
        return;
      }
      if (video.readyState < 2) return;
    }
    if (!introFinished) {
      introFinished = true;
      video.pause();
    }
    scrub(target);
  }

  function schedule() {
    if (nearby && !frame) frame = requestAnimationFrame(update);
  }

  function selectVideo() {
    if (!nearby || offer?.open) return;
    const axis = portrait.matches ? "v" : panoramic.matches && !panoramaFailed ? "pano" : "h";
    // Match the rendition to the displayed film area and the device pixel ratio.
    const baseWidth = portrait.matches ? 1080 : 1920;
    const baseHeight = axis === "v" ? 1920 : axis === "pano" ? 720 : 1080;
    const scale = Math.min(screen.clientWidth / baseWidth, screen.clientHeight / baseHeight) * devicePixelRatio;
    const connection = navigator.connection;
    const constrained = connection?.saveData || ["slow-2g", "2g", "3g"].includes(connection?.effectiveType);
    const uhd = scale >= 1.3 && !constrained && !unsupportedUhd.has(axis);
    const src = "/videos/madera-micro-" + axis + (uhd ? "-uhd" : "") + ".mp4";
    if (video.getAttribute("src") !== src) {
      stage.classList.remove("has-frame");
      stopFollowing();
      stopFrameTracking();
      playDenied = false;
      stopFinale();
      video.preload = "auto";
      video.src = src;
      video.load();
    }
    schedule();
  }

  video.addEventListener("loadeddata", () => {
    trackPresentedFrame();
    if (chapter.classList.contains("still")) {
      useCutaway(false);
      chapter.classList.remove("still");
    }
    stage.classList.add("has-frame");
    schedule();
  });
  // A visitor can take control again at any point during the automatic exit.
  function resumeManualScroll() {
    if (!finale) return;
    // Resume from the visible frame, even if the visitor touches the screen
    // during the final stroke, before the catalog starts covering the film.
    catalogOrigin = window.scrollY;
    joinTime = Math.min(catalogEnd, video.currentTime);
    stopFinale();
  }
  window.addEventListener("wheel", resumeManualScroll, { passive: true });
  window.addEventListener("touchstart", resumeManualScroll, { passive: true });
  window.addEventListener("touchmove", resumeManualScroll, { passive: true });
  window.addEventListener("pointerdown", resumeManualScroll, { passive: true });
  window.addEventListener("keydown", event => {
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " ", "Tab"].includes(event.key)) {
      resumeManualScroll();
    }
  });
  function suspend() {
    stopFollowing();
    stopFinale();
    video.pause();
    stopFrameTracking();
  }
  addEventListener("pagehide", suspend);
  video.addEventListener("seeked", () => {
    // WebKit may coalesce presentation callbacks when scrubbing a paused film.
    if (nearby && video.paused && video.readyState >= 2) annotate(video.currentTime);
    schedule();
  });
  video.addEventListener("playing", schedule);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) suspend();
    else { trackPresentedFrame(); schedule(); }
  });
  document.addEventListener("close", schedule, true);
  offer?.addEventListener("close", selectVideo, { once: true });
  video.addEventListener("error", () => {
    stage.classList.remove("has-frame");
    const source = video.getAttribute("src");
    const uhd = source?.match(/-(h|v|pano)-uhd\.mp4$/);
    if (uhd) {
      unsupportedUhd.add(uhd[1]);
      video.src = source.replace("-uhd.mp4", ".mp4");
    } else if (source?.endsWith("-pano.mp4")) {
      panoramaFailed = true;
      selectVideo();
    } else if (source) {
      useCutaway(true);
      stopFinale();
      chapter.classList.remove("is-joining");
      navigation?.style.removeProperty("--wood-nav-opacity");
      navigation?.classList.remove("wood-nav-visible");
      chapter.classList.add("still");
    }
  });
  portrait.addEventListener("change", selectVideo);
  panoramic.addEventListener("change", selectVideo);
  desktop.addEventListener("change", selectVideo);
  reduced.addEventListener("change", () => {
    stopFollowing();
    stopFinale();
    video.pause();
    released = false;
    catalogOrigin = null;
    schedule();
  });
  const observer = new IntersectionObserver(([entry]) => {
    nearby = entry.isIntersecting;
    if (nearby) { trackPresentedFrame(); selectVideo(); }
    else {
      suspend();
      chapter.classList.remove("is-joining");
      navigation?.style.removeProperty("--wood-nav-opacity");
      navigation?.classList.remove("wood-nav-visible");
      video.pause();
    }
  }, { rootMargin: "250px 0px" });
  observer.observe(chapter);
  // Keep the floating contact link out of the film, including the two seams.
  const filmVisibility = new IntersectionObserver(([entry]) => {
    chapter.classList.toggle("in-view", entry.isIntersecting);
  }, { rootMargin: "0px 0px -100px" });
  filmVisibility.observe(chapter);
  addEventListener("scroll", schedule, { passive: true });
  addEventListener("resize", measure, { passive: true });
  addEventListener("pageshow", () => { measure(); trackPresentedFrame(); });
}
