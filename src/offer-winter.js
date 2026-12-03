import { measureSnowLedges } from './offer-snow-surfaces.js';

function frostCrystal() {
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = 48;
  const ctx = sprite.getContext('2d');
  ctx.translate(24, 24);
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let arm = 0; arm < 6; arm++) {
    ctx.moveTo(0, 0); ctx.lineTo(0, -19);
    for (const y of [-8, -13]) {
      ctx.moveTo(-5, y-5); ctx.lineTo(0, y); ctx.lineTo(5, y-5);
    }
    ctx.rotate(Math.PI / 3);
  }
  ctx.lineWidth = 3.8; ctx.strokeStyle = 'rgba(124,148,160,.48)'; ctx.stroke();
  ctx.lineWidth = 2.4; ctx.strokeStyle = 'white'; ctx.stroke();
  return sprite;
}

// Paint a few fixed silhouettes once. Overlapping ice grains let light through
// at the edges; the denser centers stay visible against the cream card.
function snowSprite(variant) {
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = 48;
  const ctx = sprite.getContext('2d');
  ctx.translate(24, 24);
  let seed = 1439 + variant;
  function noise() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }

  const grains = [];
  for (let lobe = 0; lobe < 5; lobe++) {
    const angle = lobe * 2.4 + noise() * .55;
    const distance = lobe ? 5 + noise() * 6 : 0;
    const cx = Math.cos(angle) * distance;
    const cy = Math.sin(angle) * distance;
    for (let i = 0; i < 17; i++) {
      const azimuth = noise() * Math.PI * 2;
      const offset = Math.sqrt(noise()) * 6.3;
      grains.push({
        x: cx + Math.cos(azimuth) * offset,
        y: cy + Math.sin(azimuth) * offset,
        depth: noise(), radius: 1.5 + noise() * 3.5,
      });
    }
  }
  grains.sort((a, b) => a.depth - b.depth);
  for (const { x, y, depth, radius } of grains) {
    const lit = Math.max(0, Math.min(1, .32 + depth * .48 - (x + y) / 60));
    const tone = Math.round(160 + lit * 90);
    const light = ctx.createRadialGradient(x - radius * .2, y - radius * .3, 0, x, y, radius);
    light.addColorStop(0, `rgba(${tone},${tone + 4},${tone + 8},.94)`);
    light.addColorStop(.62, `rgba(${tone},${tone + 6},${tone + 10},.72)`);
    light.addColorStop(1, 'rgba(235,247,255,0)');
    ctx.fillStyle = light;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  return sprite;
}

function driftSprite(variant) {
  const sprite = document.createElement('canvas');
  sprite.width = 72; sprite.height = 32;
  const ctx = sprite.getContext('2d');
  const frost = ctx.createLinearGradient(0, 4, 0, 26);
  frost.addColorStop(0, '#fff'); frost.addColorStop(.55, '#f5fafb'); frost.addColorStop(1, '#b1c4ce');
  ctx.fillStyle = frost;
  ctx.shadowColor = 'rgba(66,85,102,.47)'; ctx.shadowBlur = 2; ctx.shadowOffsetY = 2;
  ctx.beginPath();
  ctx.moveTo(3, 23);
  ctx.bezierCurveTo(6, 14, 12, 14, 17, 15);
  ctx.bezierCurveTo(22, 6 + variant*2, 30, 6, 35, 10);
  ctx.bezierCurveTo(42, 3 + variant, 51, 8, 53, 14);
  ctx.bezierCurveTo(61, 11, 66, 18, 69, 22);
  ctx.bezierCurveTo(61, 23, 58, 27, 50, 23);
  ctx.bezierCurveTo(41, 25, 31, 21, 23, 24);
  ctx.bezierCurveTo(14, 21, 9, 25, 3, 23);
  ctx.fill();
  ctx.shadowColor = 'transparent'; ctx.fillStyle = '#fff';
  for (let i = 0; i < 16; i++) ctx.fillRect(12 + (i*13)%48, 15 + ((i+variant)*5)%6, 1.5, 1.5);
  return sprite;
}

function snowfall(dialog, signal) {
  const canvas = dialog.querySelector('.holiday-offer__snow');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const powder = Array.from({ length: 5 }, (_, i) => snowSprite(i));
  const branched = frostCrystal();
  const drifts = [0, 1, 2].map(driftSprite);
  const amount = dialog.querySelector('.holiday-offer__amount');
  const percent = dialog.querySelector('.holiday-offer__percent');
  const content = dialog.querySelector('.holiday-offer__content');
  const baseline = document.createElement('i');
  baseline.className = 'offer-snow-baseline';
  baseline.setAttribute('aria-hidden', 'true');
  percent.append(baseline);
  const flakes = [], incoming = [], fragments = [];
  let measuredAmount = amount.textContent;
  let ledges = [], width = 0, height = 0, frame = 0, last = 0, time = 0, dirty = true;

  function flake(x, y) {
    const near = Math.random();
    const crystal = Math.random() < .32;
    return { x, y, speed: 57 + near * 91, size: (crystal ? 5 : 2.8) + near * near * 8,
      phase: Math.random()*Math.PI*2, spin: Math.random()*.8-.4, alpha: .42+near*.5,
      sprite: crystal ? branched : powder[Math.floor(Math.random() * powder.length)], lands: near > .21 };
  }

  function driftSize(pile) {
    const growth = Math.sqrt(pile.mass);
    const big = pile.kind === 'ink' ? 11 : 18;
    return { w: 3 + big * growth, h: 2 + big * .45 * growth };
  }

  function shed(pile) {
    if (!pile.mass) return;
    const { w, h } = driftSize(pile);
    fragments.push({ x: pile.x, y: pile.y, w, h, sprite: pile.sprite, spin: Math.random()*3-1.5,
      tilt: pile.tilt, vx: Math.sin(pile.tilt)*17 + Math.random()*14-7, vy: 9, age: 0, life: .78+Math.random()*.65 });
    if (pile.mass > .45) fragments.push({ x: pile.x+w*.24, y: pile.y-1, w: w*.42, h: h*.55,
      sprite: pile.sprite, spin: 2, tilt: -.3, vx: 16, vy: 3, age: 0, life: .68 });
    pile.mass = 0;
  }

  function measure() {
    dirty = false;
    const old = new Map(ledges.map(pile => [pile.key, pile]));
    ledges = measureSnowLedges(dialog, canvas, baseline).map(ledge => {
      const existing = old.get(ledge.key);
      old.delete(ledge.key);
      if (existing) return Object.assign(existing, ledge);
      const pile = { ...ledge, mass: ledge.kind === 'ink' ? 0 : Math.random()*.5,
        releaseAt: time + 1.5 + Math.random()*3, sprite: drifts[Math.floor(Math.random()*drifts.length)] };
      // Seed a few incoming flakes above a newly exposed ledge. They can only
      // attach by crossing it, just like the rest of the snowfall.
      if (incoming.length < 36) {
        const p = flake(pile.x + Math.random()*4-2, pile.y - 17 - Math.random()*43);
        p.lands = true; p.aim = pile.x; p.born = time;
        incoming.push(p);
      }
      return pile;
    });
    if (amount.textContent !== measuredAmount) {
      for (const previous of old.values()) {
        if (previous.kind === 'ink') shed(previous);
      }
      measuredAmount = amount.textContent;
    }
  }

  function resize() {
    if (signal.aborted) return;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    if (width !== w || height !== h) {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      for (const p of flakes) { p.x *= w/width; p.y *= h/height; }
      width = w; height = h;
      canvas.width = Math.round(w*dpr); canvas.height = Math.round(h*dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.max(152, Math.min(228, Math.round(w*h/1550)));
      while (flakes.length < count) flakes.push(flake(Math.random()*w, Math.random()*h));
      flakes.length = count;
    }
    dirty = true;
  }

  function land(p, before) {
    let hit, earliest = Infinity;
    for (const pile of ledges) {
      const dx = p.x - pile.x;
      if (Math.abs(dx) > pile.radius) continue;
      const surface = pile.y + Math.tan(pile.tilt)*dx - pile.mass*3;
      if (before <= surface && p.y >= surface && surface < earliest) {
        hit = pile; earliest = surface;
      }
    }
    if (!hit) return false;
    if (!hit.mass) hit.releaseAt = time + 1.1 + Math.random()*2.1;
    hit.mass = Math.min(1.2, hit.mass + .14 + p.size*.028);
    if (hit.mass >= 1) hit.releaseAt = Math.min(hit.releaseAt, time+.32);
    return true;
  }

  function advanceFlake(p, dt) {
    const before = p.y;
    p.y += p.speed*dt;
    p.x += p.aim == null
      ? (7 + 12*Math.sin(time*.86+p.phase) + 5*Math.sin(p.y*.013+p.phase))*dt
      : (p.aim-p.x)*dt*3;
    if (p.x > width+7) p.x = -6;
    if (p.x < -7) p.x = width+6;
    if ((p.lands && land(p, before)) || p.y > height+8) return false;
    ctx.save(); ctx.translate(p.x,p.y); ctx.rotate(time*p.spin+p.phase);
    ctx.globalAlpha = p.alpha * (p.born == null ? 1 : Math.min(1,(time-p.born)*5));
    ctx.drawImage(p.sprite,-p.size/2,-p.size/2,p.size,p.size);
    ctx.restore();
    return true;
  }

  function stamp(sprite, x, y, w, h, tilt, alpha) {
    ctx.save(); ctx.translate(x,y); ctx.rotate(tilt); ctx.globalAlpha = alpha;
    ctx.drawImage(sprite, -w/2, -h*.72, w, h); ctx.restore();
  }

  function draw(now) {
    frame = requestAnimationFrame(draw);
    if (!width || !height || (last && now-last < 15)) return;
    const dt = last ? Math.min((now-last)/1000,.055) : 0;
    last = now; time += dt;
    if (dirty) measure();
    ctx.clearRect(0,0,width,height);
    for (const p of flakes) {
      if (!advanceFlake(p, dt)) { p.x = Math.random()*width; p.y = -8; }
    }
    for (let i = incoming.length-1; i >= 0; i--) {
      if (!advanceFlake(incoming[i], dt)) incoming.splice(i,1);
    }
    for (const pile of ledges) {
      if (!pile.mass) continue;
      if (time >= pile.releaseAt) { shed(pile); continue; }
      const {w,h} = driftSize(pile);
      stamp(pile.sprite, pile.x, pile.y, w, h, pile.tilt, 1);
    }
    for (let i = fragments.length-1; i >= 0; i--) {
      const p = fragments[i];
      p.age += dt;
      if (p.age >= p.life || p.y > height+10) { fragments.splice(i,1); continue; }
      p.vy += 215*dt; p.y += p.vy*dt; p.x += p.vx*dt; p.tilt += p.spin*dt;
      stamp(p.sprite,p.x,p.y,p.w,p.h,p.tilt,Math.min(1,(p.life-p.age)*3.5));
    }
  }

  function resume() {
    cancelAnimationFrame(frame); last = 0;
    if (!document.hidden) frame = requestAnimationFrame(draw);
  }
  const invalidate = () => { dirty = true; };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas); observer.observe(content);
  const textObserver = new MutationObserver(() => {
    invalidate();
    // Recheck the final baseline after the price's short entrance transition.
    for (const anim of amount.closest('h2').getAnimations()) anim.finished.then(invalidate, invalidate);
  });
  textObserver.observe(amount, { childList: true, characterData: true, subtree: true });
  content.addEventListener('scroll', invalidate, { passive: true, signal });
  dialog.querySelector('.holiday-offer__hat img').addEventListener('load', invalidate, { signal });
  document.fonts.ready.then(invalidate);
  document.addEventListener('visibilitychange', resume, { signal });
  resize(); resume();
  signal.addEventListener('abort', () => {
    observer.disconnect(); textObserver.disconnect(); baseline.remove();
    cancelAnimationFrame(frame); ctx.clearRect(0,0,width,height);
  }, { once: true });
}

export function startOfferWinter(dialog) {
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let effect;
  function update() {
    effect?.abort();
    if (motion.matches || !dialog.open) return;
    effect = new AbortController();
    const { signal } = effect;
    snowfall(dialog, signal);
    // The rendered image is already visible while the optional WebGL relief loads.
    import('./offer-hat.js').then(({ mountOfferHat }) => {
      if (!signal.aborted) return mountOfferHat(dialog, signal);
    }).catch(() => { /* The responsive Blender image also works on its own. */ });
  }
  motion.addEventListener('change', update);
  dialog.addEventListener('close', () => {
    motion.removeEventListener('change', update);
    effect?.abort();
  }, { once: true });
  update();
}
