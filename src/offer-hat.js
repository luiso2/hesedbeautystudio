// Use the Cycles render as the color texture and its measured camera depth as relief.
import {
  Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene,
  SRGBColorSpace, Texture, WebGLRenderer,
} from 'three';
import depthUrl from './assets/offer-hat-depth.bin?url';

export async function mountOfferHat(dialog, signal) {
  const frame = dialog.querySelector('.holiday-offer__hat');
  const image = frame.querySelector('img');
  const [depthResponse] = await Promise.all([fetch(depthUrl, { signal }), image.decode()]);
  if (!depthResponse.ok || signal.aborted) return;
  const [cols, rows, ...depth] = new Uint8Array(await depthResponse.arrayBuffer());
  if (depth.length !== cols * rows || signal.aborted) return;

  // Responsive DOM images report their CSS width. Upload the cached source at its native dimensions.
  const source = new Image();
  source.src = image.currentSrc || image.src;
  await source.decode();
  if (signal.aborted) return;
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' });
  if (!gl) return;
  const renderer = new WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true });
  renderer.setClearColor(0, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 3));

  const width = 2.78, height = width * .82;
  const geometry = new PlaneGeometry(width, height, cols - 1, rows - 1);
  const positions = geometry.getAttribute('position');
  depth.forEach((value, index) => positions.setZ(index, (value - 128) / 100));
  positions.needsUpdate = true;
  const texture = new Texture(source);
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  const material = new MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false });
  const hat = new Mesh(geometry, material);
  hat.rotation.y = -.055;
  const scene = new Scene();
  scene.add(hat);
  const camera = new OrthographicCamera(-width/2, width/2, height/2, -height/2, .1, 10);
  camera.position.z = 4;
  let targetX = 0, targetY = 0, animation = 0;
  function render() {
    animation = 0;
    if (!dialog.open || document.hidden || signal.aborted || gl.isContextLost()) return;
    hat.rotation.x += (targetX - hat.rotation.x) * .20;
    hat.rotation.y += (targetY - hat.rotation.y) * .20;
    renderer.render(scene, camera);
    frame.classList.add('is-rendered');
    if (Math.abs(hat.rotation.x-targetX) + Math.abs(hat.rotation.y-targetY) > .0004) invalidate();
  }
  function invalidate() {
    if (!animation) animation = requestAnimationFrame(render);
  }
  function resize() {
    renderer.setSize(frame.clientWidth, frame.clientHeight, false);
    invalidate();
  }
  function rest() { targetX = targetY = 0; invalidate(); }
  dialog.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse') return;
    const box = dialog.getBoundingClientRect();
    targetX = (.5 - (event.clientY-box.top)/box.height) * .09;
    targetY = ((event.clientX-box.left)/box.width - .5) * .12;
    invalidate();
  }, { passive: true, signal });
  dialog.addEventListener('pointerleave', rest, { signal });
  document.addEventListener('visibilitychange', rest, { signal });
  canvas.addEventListener('webglcontextlost', () => frame.classList.remove('is-rendered'), { signal });
  canvas.addEventListener('webglcontextrestored', resize, { signal });
  const observer = new ResizeObserver(resize);
  observer.observe(frame);
  frame.append(canvas);
  resize();
  signal.addEventListener('abort', () => {
    observer.disconnect();
    cancelAnimationFrame(animation);
    frame.classList.remove('is-rendered');
    geometry.dispose(); texture.dispose(); material.dispose();
    renderer.dispose(); renderer.forceContextLoss();
    canvas.remove();
  }, { once: true });
}
