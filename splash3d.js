// Opstartlogo in echte 3D: gouden medaillon met uitstekende M, metalen reflecties, draait rond.
// Valt terug op het CSS-logo als WebGL of three.js niet laadt.
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

const host = document.querySelector(".smark3d");
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

function strokeOutline(pts, h) {
  // omtrek van een lijn met dikte 2h en scherpe (miter) hoeken, zoals de M in het logo
  const seg = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0], dy = pts[i + 1][1] - pts[i][1], l = Math.hypot(dx, dy);
    seg.push({ n: [-dy / l, dx / l] });
  }
  const side = (sgn) => pts.map((p, k) => {
    if (k === 0) return [p[0] + sgn * seg[0].n[0] * h, p[1] + sgn * seg[0].n[1] * h];
    if (k === pts.length - 1) { const n = seg[k - 1].n; return [p[0] + sgn * n[0] * h, p[1] + sgn * n[1] * h]; }
    const a = seg[k - 1].n, b = seg[k].n; let mx = a[0] + b[0], my = a[1] + b[1]; const ml = Math.hypot(mx, my); mx /= ml; my /= ml;
    const len = h / (mx * b[0] + my * b[1]);
    return [p[0] + sgn * mx * len, p[1] + sgn * my * len];
  });
  return side(1).concat(side(-1).reverse());
}

function build() {
  const S = 178, cx = 256, cy = 262; // SVG-coördinaten → 3D (ring = straal 1)
  const toV = ([x, y]) => new THREE.Vector2((x - cx) / S, -(y - cy) / S);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  const size = 200;
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2.5));
  renderer.setSize(size, size);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 20);
  camera.position.set(0, 0, 4.6);

  const gold = new THREE.MeshStandardMaterial({ color: 0xe2c07c, metalness: 1, roughness: 0.22 });
  const goldDark = new THREE.MeshStandardMaterial({ color: 0xb08a48, metalness: 1, roughness: 0.32 });
  const face = new THREE.MeshStandardMaterial({ color: 0x17141c, metalness: 0.55, roughness: 0.38 });
  const plum = new THREE.MeshStandardMaterial({ color: 0x8a64b8, metalness: 0.8, roughness: 0.3 });
  const gem = new THREE.MeshPhysicalMaterial({ color: 0xb48ae0, metalness: 0.1, roughness: 0.05, transmission: 0.35, thickness: 0.3,
    clearcoat: 1, emissive: 0x3a1f5a, emissiveIntensity: 0.6 });

  const coin = new THREE.Group();
  // schijf met gouden rand
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.97, 0.97, 0.12, 96, 1), [goldDark, face, face]);
  disc.rotation.x = Math.PI / 2; coin.add(disc);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(1, 0.06, 32, 128), gold); coin.add(rim);
  for (const z of [0.062, -0.062]) {
    const inner = new THREE.Mesh(new THREE.TorusGeometry(0.88, 0.009, 12, 128), plum); inner.position.z = z; coin.add(inner);
  }
  // M als uitgezaagd reliëf, voor en achter
  const shape = new THREE.Shape(strokeOutline([[168, 338], [168, 180], [256, 284], [344, 180], [344, 338]], 17).map(toV));
  const mGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.07, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.014, bevelSegments: 4, curveSegments: 1 });
  const front = new THREE.Mesh(mGeo, gold); front.position.z = 0.06; coin.add(front);
  const back = new THREE.Mesh(mGeo, gold); back.rotation.y = Math.PI; back.position.z = -0.06; coin.add(back);
  // diamantje
  const g = new THREE.Mesh(new THREE.OctahedronGeometry(1, 0), gem);
  g.scale.set(0.1, 0.14, 0.07); g.position.set(0, -(336 - cy) / S, 0.13); coin.add(g);
  const g2 = g.clone(); g2.position.z = -0.13; coin.add(g2);
  coin.scale.setScalar(0.92);
  scene.add(coin);

  const key = new THREE.DirectionalLight(0xfff1d6, 2.2); key.position.set(2, 2.5, 3); scene.add(key);
  const rimL = new THREE.PointLight(0x9b6fd6, 6, 8); rimL.position.set(-2.2, -0.6, 1.2); scene.add(rimL);

  host.classList.add("gl");
  renderer.domElement.className = "sm-gl";
  host.appendChild(renderer.domElement);

  const t0 = performance.now();
  const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  function frame(now) {
    if (!host.isConnected || !host.getClientRects().length) { renderer.dispose(); pmrem.dispose(); return; }
    const t = (now - t0) / 1000;
    if (!frame.done && t > 2.7) { frame.done = 1; dispatchEvent(new Event("ms-splash-done")); }
    const cyc = 4.2, spin = 2.6; const k = t % cyc;
    const turns = Math.floor(t / cyc);
    coin.rotation.y = reduce ? 0.35 : (turns + (k < spin ? ease(k / spin) : 1)) * Math.PI * 2 + 0.35;
    coin.rotation.x = 0.16 + Math.sin(t * 1.3) * 0.04;
    coin.position.y = Math.sin(t * 1.6) * 0.03;
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

try {
  if (host) build();
} catch (e) {
  // geen WebGL: CSS-logo blijft staan
}
