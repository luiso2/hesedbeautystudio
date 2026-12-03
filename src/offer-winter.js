function snowSprite(crystal) {
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = 48;
  const ctx = sprite.getContext('2d');
  ctx.translate(24, 24);
  if (crystal) {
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
  } else {
    // A snow aggregate has an uneven edge and a lit face, even when slightly out of focus.
    ctx.shadowColor = 'rgba(91,117,132,.35)'; ctx.shadowBlur = 4; ctx.shadowOffsetY = 1.8;
    const light = ctx.createLinearGradient(-10,-14,10,15);
    light.addColorStop(0, '#ffffff'); light.addColorStop(.58, '#f5fafb'); light.addColorStop(1, '#c5d3dc');
    ctx.fillStyle = light;
    ctx.beginPath();
    ctx.moveTo(-13, -1); ctx.bezierCurveTo(-16,-8,-9,-14,-2,-12);
    ctx.bezierCurveTo(4,-17,12,-10,11,-5); ctx.bezierCurveTo(17,0,13,7,8,8);
    ctx.bezierCurveTo(4,15,-3,12,-7,9); ctx.bezierCurveTo(-14,10,-18,4,-13,-1);
    ctx.fill();
  }
  return sprite;
}

function snowfall(canvas, signal) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const sprites = [snowSprite(false), snowSprite(true)];
  const flakes = Array.from({ length: 68 }, (_, i) => {
    const near = Math.random();
    return {
      x: Math.random(), y: Math.random(), phase: Math.random() * Math.PI * 2,
      size: (i % 3 === 0 ? 6 : 3) + near * near * 10, speed: 17 + near * 24,
      drift: 4 + near * 8, alpha: .48 + near * .48, sprite: sprites[i % 3 === 0 ? 1 : 0],
    };
  });
  let width, height, last = 0, time = 0, frame = 0;
  function resize() {
    width = canvas.clientWidth; height = canvas.clientHeight;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  function draw(now) {
    frame = requestAnimationFrame(draw);
    if (last && now-last < 1000/30) return;
    const step = last ? Math.min((now-last)/1000, .08) : 0;
    last = now; time += step;
    ctx.clearRect(0, 0, width, height);
    for (const flake of flakes) {
      const x = flake.x*width + Math.sin(time*.52+flake.phase)*flake.drift;
      const y = (flake.y*height + time*flake.speed) % (height+20) - 10;
      ctx.save();
      ctx.translate(x,y); ctx.rotate(Math.sin(time*.48+flake.phase)*.6);
      ctx.globalAlpha = flake.alpha * (.65 + .35*Math.min(1,Math.abs(flake.x-.5)*3));
      ctx.drawImage(flake.sprite, -flake.size/2, -flake.size/2, flake.size, flake.size);
      ctx.restore();
    }
  }
  function resume() {
    cancelAnimationFrame(frame); last = 0;
    if (!document.hidden) frame = requestAnimationFrame(draw);
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize(); resume();
  document.addEventListener('visibilitychange', resume, { signal });
  signal.addEventListener('abort', () => {
    observer.disconnect(); cancelAnimationFrame(frame); ctx.clearRect(0, 0, width, height);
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
    snowfall(dialog.querySelector('.holiday-offer__snow'), signal);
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
