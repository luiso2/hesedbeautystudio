// Locate the actual ink and fabric edges in snow-canvas coordinates. These small
// alpha masks are read only when the offer, its fonts or its layout changes.
export function measureSnowLedges(dialog, canvas, baseline) {
  const origin = canvas.getBoundingClientRect();
  if (!origin.width) return [];
  const scale = canvas.clientWidth / origin.width;
  const x = value => (value - origin.left) * scale;
  const y = value => (value - origin.top) * scale;
  const ledges = [];

  function sample(key, kind, rect, paint, spacing, limit, clip) {
    const width = Math.ceil(rect.width * scale) + 4;
    const height = Math.ceil(rect.height * scale) + 4;
    if (width < 5 || height < 5) return;
    const mask = document.createElement('canvas');
    mask.width = width; mask.height = height;
    const ink = mask.getContext('2d', { willReadFrequently: true });
    paint(ink, width, height);
    const rgba = ink.getImageData(0, 0, width, height).data;
    const tops = new Float32Array(width).fill(Infinity);
    let crest = height;
    for (let col = 0; col < width; col++) {
      for (let row = 0; row < height; row++) {
        if (rgba[(row * width + col) * 4 + 3] < 125) continue;
        tops[col] = row; crest = Math.min(crest, row); break;
      }
    }
    const candidates = [];
    for (let col = 3; col < width - 3; col++) {
      const slope = (tops[col + 2] - tops[col - 2]) / 4;
      if (!Number.isFinite(slope) || Math.abs(slope) > 1.05 || tops[col] > crest + height * .33) continue;
      candidates.push({ col, top: tops[col], slope });
    }
    candidates.sort((a, b) => (a.top + Math.abs(a.slope)*4) - (b.top + Math.abs(b.slope)*4));
    const peaks = [];
    for (const point of candidates) {
      if (!peaks.some(other => Math.abs(other.col - point.col) < spacing)) peaks.push(point);
      if (peaks.length === limit) break;
    }
    peaks.sort((a,b) => a.col-b.col).forEach((point, i) => {
      const top = y(rect.top) + point.top - 2;
      if (clip && (top < y(clip.top)+2 || top > y(clip.bottom)-3)) return;
      ledges.push({ key: key + '-' + i, kind, x: x(rect.left) + point.col - 2, y: top,
        tilt: Math.atan(point.slope), radius: kind === 'hat' ? 8 : 5 });
    });
  }

  const hat = dialog.querySelector('.holiday-offer__hat');
  const img = hat.querySelector('img');
  if (img.complete && img.naturalWidth) {
    const rotation = new DOMMatrixReadOnly(getComputedStyle(hat).transform);
    sample('hat', 'hat', hat.getBoundingClientRect(), (ink, w, h) => {
      ink.translate(w/2, h/2);
      ink.rotate(Math.atan2(rotation.b, rotation.a));
      ink.drawImage(img, -hat.offsetWidth/2, -hat.offsetHeight/2, hat.offsetWidth, hat.offsetHeight);
    }, 12, 5);
  }

  const amount = dialog.querySelector('.holiday-offer__amount');
  const percent = dialog.querySelector('.holiday-offer__percent');
  const clip = dialog.querySelector('.holiday-offer__content').getBoundingClientRect();
  const baselineY = baseline.getBoundingClientRect().top;
  for (const element of [amount, percent]) {
    const node = element.firstChild;
    const style = getComputedStyle(element);
    const range = document.createRange();
    for (let i = 0; i < node.length; i++) {
      range.setStart(node, i); range.setEnd(node, i + 1);
      const rect = range.getBoundingClientRect();
      sample('ink-' + amount.textContent + '-' + node.data[i] + '-' + i, 'ink', rect, ink => {
        ink.font = style.fontStyle + ' ' + style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
        ink.fillText(node.data[i], 2, 2 + (baselineY - rect.top)*scale);
      }, 9, element === percent ? 2 : 3, clip);
    }
  }

  for (const button of dialog.querySelectorAll('[data-offer-book], .holiday-offer__close')) {
    const rect = button.getBoundingClientRect();
    const w = rect.width * scale;
    const close = !button.dataset.offerBook;
    const stops = close ? [.5] : [.12, .28, .55, .71, .86];
    for (const [i, fraction] of stops.entries()) {
      ledges.push({ key: (button.dataset.offerBook || 'close') + '-' + i, kind: 'button',
        x: x(rect.left) + w*fraction, y: y(rect.top)+1, radius: close ? 4 : 8, tilt: 0 });
    }
  }
  return ledges;
}
