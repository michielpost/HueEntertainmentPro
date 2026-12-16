const effectNames = ['rainbow', 'wave', 'chase', 'pulse', 'sparkle'];
const effectLabels = {
  rainbow: 'Rainbow',
  wave: 'Wave',
  chase: 'Chase',
  pulse: 'Pulse',
  sparkle: 'Sparkle'
};

const gridRows = [
  { bridge: 'demoLocations1', y: 0.8, points: [[1, -0.8], [2, -0.3], [3, 0], [4, 0.3], [5, 0.8]] },
  { bridge: 'demoLocations1', y: 0.4, points: [[6, -0.8], [7, -0.5], [8, 0], [9, 0.5], [10, 0.8]] },
  { bridge: 'demoLocations1', y: 0, points: [[11, -0.8], [12, -0.5], [14, 0.5], [15, 0.8]] },
  { bridge: 'demoLocations2', y: -0.4, points: [[1, -0.8], [2, -0.5], [3, 0], [4, 0.5], [5, 0.8]] },
  { bridge: 'demoLocations2', y: -0.8, points: [[6, -0.8], [7, -0.3], [8, 0], [9, 0.3], [10, 0.8]] }
];

const lights = gridRows.flatMap(row => row.points.map(([id, x]) => ({
  bridge: row.bridge,
  id,
  x,
  y: row.y,
  z: 0,
  hex: '000000',
  bri: 0
})));

const rendererType = document.body.dataset.renderer;
const statusElement = document.querySelector('[data-effect-status]');
const effectButtons = [...document.querySelectorAll('[data-effect]')];
let selectedEffect = 'auto';
let displayedStatus = '';
let startedAt = performance.now();
let lastFrame = 0;
let threePreview;

function hueToRgb(p, q, t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hsl(hue, saturation, lightness) {
  const h = ((hue % 1) + 1) % 1;
  const q = lightness < 0.5
    ? lightness * (1 + saturation)
    : lightness + saturation - lightness * saturation;
  const p = 2 * lightness - q;
  const channel = value => Math.round(value * 255).toString(16).padStart(2, '0');
  return channel(hueToRgb(p, q, h + 1 / 3))
    + channel(hueToRgb(p, q, h))
    + channel(hueToRgb(p, q, h - 1 / 3));
}

function applyEffect(light, index, time, effect) {
  switch (effect) {
    case 'rainbow':
      light.hex = hsl(time * 0.07 + index / lights.length + light.y * 0.08, 0.95, 0.55);
      light.bri = 0.72 + 0.28 * Math.sin(time * 2 + index * 0.4);
      break;
    case 'wave': {
      const wave = 0.5 + 0.5 * Math.sin(time * 2.8 - light.x * 4.5 + light.y * 3);
      light.hex = hsl(0.53 + 0.25 * (0.5 + 0.5 * Math.sin(time * 0.35 + light.x)), 0.95, 0.55);
      light.bri = 0.06 + 0.94 * wave * wave;
      break;
    }
    case 'chase': {
      const head = (time * 8) % lights.length;
      const distance = (index - head + lights.length) % lights.length;
      light.hex = hsl((Math.floor(time / 4) % 2 === 0 ? 0.53 : 0.86) + index * 0.003, 0.95, 0.58);
      light.bri = distance < 4 ? 1 - distance / 4 : 0.025;
      break;
    }
    case 'pulse': {
      const pulse = 0.5 + 0.5 * Math.sin(time * 3.2);
      light.hex = hsl(time * 0.05, 0.9, 0.55);
      light.bri = 0.08 + 0.92 * Math.pow(pulse, 1.5);
      break;
    }
    case 'sparkle': {
      const noise = Math.sin(time * 7 + index * 12.9898) * 43758.5453;
      const sparkle = noise - Math.floor(noise);
      light.hex = hsl(time * 0.025 + index / lights.length, 0.75, sparkle > 0.72 ? 0.72 : 0.4);
      light.bri = sparkle > 0.72 ? 1 : 0.035;
      break;
    }
  }
}

function currentEffect(time) {
  if (selectedEffect !== 'auto') return selectedEffect;
  return effectNames[Math.floor(time / 10) % effectNames.length];
}

function updateStatus(effect) {
  const status = selectedEffect === 'auto' ? `Auto show · ${effectLabels[effect]}` : effectLabels[effect];
  if (status !== displayedStatus) {
    statusElement.textContent = status;
    displayedStatus = status;
  }
}

function renderFrame(now, force = false) {
  if (!force && now - lastFrame < 50) return;
  lastFrame = now;
  const time = (now - startedAt) / 1000;
  const effect = currentEffect(time);
  updateStatus(effect);

  lights.forEach((light, index) => applyEffect(light, index, time, effect));
  if (rendererType === '3d') {
    threePreview.scheduleLightUpdate(lights);
  } else {
    for (const light of lights) {
      window.placeLight(light.bridge, light.id, light.x, light.y, light.hex, light.bri);
    }
  }
}

function animationLoop(now) {
  renderFrame(now);
  requestAnimationFrame(animationLoop);
}

function selectEffect(effect) {
  selectedEffect = effect;
  startedAt = performance.now();
  for (const button of effectButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.effect === effect));
  }
  renderFrame(startedAt, true);
}

for (const button of effectButtons) {
  button.addEventListener('click', () => selectEffect(button.dataset.effect));
}

document.querySelector('[data-fullscreen]').addEventListener('click', async () => {
  if (document.fullscreenElement) {
    await document.exitFullscreen();
  } else {
    await document.getElementById('previewWrapper').requestFullscreen();
  }
});

document.addEventListener('fullscreenchange', () => window.dispatchEvent(new Event('resize')));

async function startDemo() {
  try {
    if (rendererType === '3d') {
      threePreview = await import('./threejs/threejspreview.js');
      threePreview.renderPreviewGrid();
    } else {
      window.renderPreviewGrid(false);
    }
    renderFrame(performance.now(), true);
    requestAnimationFrame(animationLoop);
  } catch (error) {
    console.error('Unable to start the standalone preview:', error);
    document.getElementById('previewError').hidden = false;
  }
}

startDemo();
