// 3D 起步工程（Vite + Three.js）
// 目的：把「光照 / 环境贴图 / 阴影 / 后处理 / glTF 动画 / HUD」这些容易漏的地基先搭好，
// 让你专心做美术方向和玩法。交付前必须替换掉占位模型与贴图。
//
// 本地模型约定：放到 public/assets/hero.glb，代码会自动优先加载它。
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

// ===== 渲染器 =====
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const BG = new THREE.Color(0x070b14);
const scene = new THREE.Scene();
scene.background = BG;
scene.fog = new THREE.FogExp2(BG, 0.045);

const camera = new THREE.PerspectiveCamera(48, innerWidth / innerHeight, 0.1, 120);
camera.position.set(4.2, 2.4, 6.2);

const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 1.15, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 2.6;
controls.maxDistance = 14;
controls.maxPolarAngle = Math.PI * 0.49;
controls.update();

// ===== 环境贴图：免下载的室内环境，先把 IBL 打上 =====
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
pmrem.dispose();

// ===== 光照 =====
const sun = new THREE.DirectionalLight(0xffd9b0, 2.6);
sun.position.set(5, 8, 3);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { near: 1, far: 30, left: -7, right: 7, top: 7, bottom: -7 });
sun.shadow.bias = -0.0004;
scene.add(sun);

const rim = new THREE.DirectionalLight(0x4fd1ff, 1.6);
rim.position.set(-6, 3, -5);
scene.add(rim);
scene.add(new THREE.HemisphereLight(0x223355, 0x05070c, 0.5));

// ===== 地面（程序化 PBR 贴图，换真实贴图时保持同样的 repeat） =====
function makeGroundTextures() {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#1a2230';
  g.fillRect(0, 0, size, size);
  for (let i = 0; i < 9000; i++) {
    const v = 20 + Math.random() * 30;
    g.fillStyle = `rgba(${v + 14},${v + 22},${v + 36},${0.25 + Math.random() * 0.35})`;
    g.fillRect(Math.random() * size, Math.random() * size, 2, 2);
  }
  g.strokeStyle = 'rgba(6,10,18,.85)';
  g.lineWidth = 6;
  for (let x = 0; x <= size; x += 128) {
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, size); g.stroke();
    g.beginPath(); g.moveTo(0, x); g.lineTo(size, x); g.stroke();
  }
  const map = new THREE.CanvasTexture(c);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(6, 6);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const rough = map.clone();
  rough.colorSpace = THREE.NoColorSpace;
  rough.needsUpdate = true;
  return { map, rough };
}

const groundTex = makeGroundTextures();
const ground = new THREE.Mesh(
  new THREE.CircleGeometry(26, 96),
  new THREE.MeshStandardMaterial({ map: groundTex.map, roughnessMap: groundTex.rough, roughness: 0.85, metalness: 0.05, color: 0x9aa6b8 }),
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

// ===== 展台（Lathe 曲线，别用圆柱体凑） =====
const pedestal = new THREE.Mesh(
  new THREE.LatheGeometry(
    [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(1.15, 0.0),
      new THREE.Vector2(1.2, 0.1),
      new THREE.Vector2(0.92, 0.22),
      new THREE.Vector2(0.86, 0.5),
      new THREE.Vector2(0.95, 0.62),
      new THREE.Vector2(0.9, 0.7),
      new THREE.Vector2(0.0, 0.7),
    ],
    96,
  ),
  new THREE.MeshStandardMaterial({ color: 0x2b3444, metalness: 0.85, roughness: 0.32 }),
);
pedestal.castShadow = true;
pedestal.receiveShadow = true;
scene.add(pedestal);

const ring = new THREE.Mesh(
  new THREE.TorusGeometry(1.16, 0.018, 16, 160),
  new THREE.MeshStandardMaterial({ color: 0x0a1622, emissive: 0x4fd1ff, emissiveIntensity: 3.2, metalness: 0.2, roughness: 0.4 }),
);
ring.rotation.x = Math.PI / 2;
ring.position.y = 0.71;
scene.add(ring);

// ===== 主角：优先本地 assets/hero.glb → 在线示例 → 程序化 =====
const heroPivot = new THREE.Group();
heroPivot.position.y = 0.72;
scene.add(heroPivot);

const loaderEl = document.getElementById('loader');
const barEl = document.getElementById('bar');
const errEl = document.getElementById('lerr');
const hideLoader = () => loaderEl.classList.add('done');
const fail = (msg) => {
  errEl.style.display = 'block';
  errEl.textContent = msg;
  hideLoader();
};

function proceduralHero() {
  const geo = new THREE.IcosahedronGeometry(0.62, 8);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(pos, i);
    v.multiplyScalar(1 + 0.05 * Math.sin(v.x * 7.1) * Math.cos(v.y * 6.3) * Math.sin(v.z * 5.7));
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshPhysicalMaterial({ color: 0x2f6bff, metalness: 0.9, roughness: 0.18, clearcoat: 1, clearcoatRoughness: 0.08 }),
  );
  mesh.castShadow = true;
  return mesh;
}

const manager = new THREE.LoadingManager();
manager.onProgress = (_u, loaded, total) => {
  barEl.style.width = `${Math.min(95, Math.round((loaded / Math.max(total, 1)) * 100))}%`;
};
const gltfLoader = new GLTFLoader(manager);

let mixers = [];
function mountModel(gltf) {
  gltf.scene.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      if (o.material) o.material.envMapIntensity = 1.2;
    }
  });
  const box = new THREE.Box3().setFromObject(gltf.scene);
  const size = box.getSize(new THREE.Vector3());
  gltf.scene.scale.setScalar(1.15 / Math.max(size.x, size.y, size.z));
  gltf.scene.position.y = 0.62;
  heroPivot.add(gltf.scene);

  // 带动画就播：交付的角色必须有 idle/移动动画
  if (gltf.animations?.length) {
    const mixer = new THREE.AnimationMixer(gltf.scene);
    mixer.clipAction(gltf.animations[0]).play();
    mixers.push(mixer);
  }
}

function loadRemoteFallback() {
  gltfLoader.load(
    'https://threejs.org/examples/models/gltf/DamagedHelmet/glTF/DamagedHelmet.gltf',
    (gltf) => {
      mountModel(gltf);
      barEl.style.width = '100%';
      setTimeout(hideLoader, 120);
    },
    undefined,
    () => {
      heroPivot.add(proceduralHero());
      fail('本地/在线模型都没加载到，已用程序化主角顶上（交付前必须换成真实资产）。');
    },
  );
}

gltfLoader.load(
  '/assets/hero.glb',
  (gltf) => {
    mountModel(gltf);
    barEl.style.width = '100%';
    setTimeout(hideLoader, 120);
  },
  undefined,
  () => loadRemoteFallback(),
);

// ===== 漂浮微粒 =====
function makeSprite() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(190,235,255,1)');
  grad.addColorStop(0.4, 'rgba(90,180,255,.55)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const COUNT = 420;
const positions = new Float32Array(COUNT * 3);
for (let i = 0; i < COUNT; i++) {
  const r = 2.2 + Math.random() * 5.5;
  const a = Math.random() * Math.PI * 2;
  positions[i * 3] = Math.cos(a) * r;
  positions[i * 3 + 1] = 0.2 + Math.random() * 3.4;
  positions[i * 3 + 2] = Math.sin(a) * r;
}
const dustGeo = new THREE.BufferGeometry();
dustGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
const dust = new THREE.Points(
  dustGeo,
  new THREE.PointsMaterial({ size: 0.05, map: makeSprite(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, color: 0x9fd8ff, opacity: 0.75 }),
);
scene.add(dust);

// ===== 后处理 =====
const composer = new EffectComposer(renderer);
composer.setPixelRatio(Math.min(devicePixelRatio, 2));
composer.setSize(innerWidth, innerHeight);
composer.addPass(new RenderPass(scene, camera));
composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.55, 0.7, 0.82));
composer.addPass(new ShaderPass({
  uniforms: { tDiffuse: { value: null }, strength: { value: 0.55 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float strength; varying vec2 vUv;
    void main(){
      vec4 c = texture2D(tDiffuse, vUv);
      float v = smoothstep(0.36, 0.86, length(vUv - 0.5) * 1.6);
      c.rgb *= 1.0 - v * strength;
      gl_FragColor = c;
    }`,
}));
composer.addPass(new OutputPass());

// ===== 循环 =====
const clock = new THREE.Clock();
const statsEl = document.getElementById('stats');
let frames = 0;
let fpsAt = performance.now();
let paused = false;

function animate() {
  requestAnimationFrame(animate);
  if (paused) return;
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;

  heroPivot.rotation.y += dt * 0.22;
  heroPivot.position.y = 0.72 + Math.sin(t * 1.4) * 0.045;
  ring.material.emissiveIntensity = 2.6 + Math.sin(t * 2.2) * 1.1;
  dust.rotation.y += dt * 0.02;
  for (const m of mixers) m.update(dt);
  controls.update();
  composer.render();

  frames++;
  const now = performance.now();
  if (now - fpsAt > 500) {
    statsEl.textContent = `FPS ${Math.round((frames * 1000) / (now - fpsAt))}`;
    frames = 0;
    fpsAt = now;
  }
}
animate();

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
});
document.addEventListener('visibilitychange', () => {
  paused = document.hidden;
  if (!document.hidden) clock.getDelta();
});
