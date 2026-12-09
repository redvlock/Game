import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export type OfficeTierId = 'garasjen' | 'coworking' | 'kontoretasje' | 'hovedkvarter';
export type CameraPresetId = 'oversikt' | 'pulter' | 'serverrom';

export interface PersonFigurSpec {
  bakgrunn?: string;
  hud: string;
  haarStil: 'kort' | 'lang' | 'knute' | 'kroller' | 'sideskill' | 'skallaSkjegg' | string;
  haarFarge: string;
  klaerFarge: string;
  briller: boolean;
  antrekk: 'hettegense' | 'blazer' | 'vest' | 'hals' | 'crewneck' | 'dress' | string;
  merkeFarge: string;
}

export interface OfficePerson3D {
  uid: string;
  isFounder: boolean;
  name: string;
  roleId: string;
  roleName: string;
  level: number;
  traitId: string;
  motivation: number;
  status: 'jobber' | 'boostet' | 'pause' | 'sliten';
  figur: PersonFigurSpec;
}

export interface OfficeSyncPayload {
  visible: boolean;
  officeId: OfficeTierId;
  officeName: string;
  companyName: string;
  people: OfficePerson3D[];
  selectedUid: string;
  compute: number;
  dangerPct: number;
  isTraining: boolean;
  serverModeId: string;
  overtimeId: string;
  onSelectPerson?: (uid: string) => void;
  onFallback?: (failed: boolean) => void;
}

interface StationRig {
  uid: string;
  signature: string;
  group: THREE.Group;
  hitMesh: THREE.Mesh;
  selectionRing: THREE.Mesh;
  statusBeacon: THREE.Mesh;
  upperTorso: THREE.Group;
  headGroup: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  mugSteam?: THREE.Mesh;
  screenCanvases: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; tex: THREE.CanvasTexture; roleId: string }[];
  person: OfficePerson3D;
  seatIndex: number;
  baseWorldPos: THREE.Vector3;
}

interface ServerRackRig {
  group: THREE.Group;
  leds: THREE.Mesh[];
  phaseOffset: number;
}

const HEAD_ACCESSORIES = ['none', 'headphones', 'cap', 'beanie', 'lanyard', 'glassesRim'] as const;
const MUG_COLORS = ['#FFFFFF', '#1D4ED8', '#047857', '#D97706', '#DC2626', '#7C3AED', '#0F172A', '#0EA5E9'];
const CHAIR_COLORS = ['#1E293B', '#1D4ED8', '#047857', '#B45309', '#6D28D9', '#0F766E', '#334155', '#BE185D'];

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function detectSoftwareGl(gl: WebGLRenderingContext | WebGL2RenderingContext | null): boolean {
  if (!gl) return false;
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) {
      const rendererStr = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
      if (/SwiftShader|llvmpipe|Software Rasterizer|Mesa OffScreen|ANGLE.*SwiftShader/i.test(rendererStr)) {
        return true;
      }
    }
    const basicRenderer = String(gl.getParameter(gl.RENDERER) || '');
    return /SwiftShader|llvmpipe|Software/i.test(basicRenderer);
  } catch {
    return false;
  }
}

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    const mat = (mesh as { material?: THREE.Material | THREE.Material[] }).material;
    if (mat) {
      const mats = Array.isArray(mat) ? mat : [mat];
      for (const m of mats) {
        const std = m as THREE.MeshStandardMaterial;
        if (std.map) std.map.dispose();
        if (std.emissiveMap) std.emissiveMap.dispose();
        m.dispose();
      }
    }
  });
}

function makeContactShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 62);
    grad.addColorStop(0, 'rgba(15, 23, 42, 0.34)');
    grad.addColorStop(0.55, 'rgba(15, 23, 42, 0.14)');
    grad.addColorStop(1, 'rgba(15, 23, 42, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function paintSignCanvas(companyName: string, officeName: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(0, 0, 512, 128);
    ctx.strokeStyle = '#38BDF8';
    ctx.lineWidth = 4;
    ctx.strokeRect(8, 8, 496, 112);

    ctx.fillStyle = '#F8FAFC';
    ctx.font = 'bold 38px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const title = (companyName || 'Serverrommet AS').slice(0, 22);
    ctx.fillText(title, 256, 52);

    ctx.fillStyle = '#93C5FD';
    ctx.font = '600 20px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText((officeName || 'Kontor').toUpperCase(), 256, 92);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function paintScreenTexture(
  ctx: CanvasRenderingContext2D,
  roleId: string,
  seed: number,
  phase: number,
  isTraining: boolean,
  isPaused: boolean
): void {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.fillStyle = isPaused ? '#1E293B' : '#0B1324';
  ctx.fillRect(0, 0, w, h);

  // Top bar
  ctx.fillStyle = '#172540';
  ctx.fillRect(0, 0, w, 16);
  ctx.fillStyle = '#38BDF8';
  ctx.fillRect(6, 5, 16, 6);
  ctx.fillStyle = '#10B981';
  ctx.fillRect(26, 5, 12, 6);

  if (isPaused) {
    ctx.fillStyle = '#F59E0B';
    ctx.fillRect(w * 0.25, h * 0.44, w * 0.5, 10);
    ctx.fillStyle = '#64748B';
    ctx.fillRect(w * 0.32, h * 0.58, w * 0.36, 6);
    return;
  }

  const speed = isTraining ? 2.5 : 0.7;
  const scroll = Math.floor(phase * speed * 14 + seed) % 40;

  if (roleId === 'ux_designer') {
    // Wireframe cards & palette blocks
    ctx.fillStyle = '#1E293B';
    ctx.fillRect(10, 24, w - 20, 48);
    ctx.fillStyle = '#EC4899';
    ctx.fillRect(16, 30, 38, 36);
    ctx.fillStyle = '#38BDF8';
    ctx.fillRect(60, 30, 46, 16);
    ctx.fillStyle = '#A78BFA';
    ctx.fillRect(60, 50, 62, 16);
    ctx.fillStyle = '#334155';
    ctx.fillRect(10, 80, (w - 26) / 2, 36);
    ctx.fillRect(16 + (w - 26) / 2, 80, (w - 26) / 2, 36);
  } else if (roleId === 'sikkerhetsekspert') {
    // Shield & pulse wave
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let x = 8; x < w - 8; x += 10) {
      const y = h * 0.52 + Math.sin(x * 0.14 + phase * 3 + seed) * 18;
      if (x === 8) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.fillStyle = '#34D399';
    ctx.fillRect(10, 24, 54, 8);
    ctx.fillStyle = '#F59E0B';
    ctx.fillRect(72, 24, 34, 8);
  } else if (roleId === 'produktsjef' || roleId === 'founder') {
    // Bar chart + roadmap
    const bars = [0.42, 0.65, 0.54, 0.82, 0.94];
    bars.forEach((b, i) => {
      const bh = Math.max(12, Math.round(b * 62 + Math.sin(phase * 2 + i) * 5));
      ctx.fillStyle = i === 4 ? '#38BDF8' : '#3B82F6';
      ctx.fillRect(14 + i * 24, h - 14 - bh, 16, bh);
    });
  } else {
    // Scrolling code/data lines
    const colors = ['#60A5FA', '#34D399', '#FBBF24', '#C084FC', '#94A3B8'];
    for (let row = 0; row < 7; row++) {
      const y = 24 + ((row * 14 + scroll) % (h - 32));
      const indent = ((row + seed) % 3) * 12;
      const lineW = 36 + (((row * 29 + seed) % 64));
      ctx.fillStyle = colors[(row + seed) % colors.length];
      ctx.fillRect(10 + indent, y, Math.min(w - 24 - indent, lineW), 6);
    }
  }
}

export class OfficeScene3D {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls | null = null;
  private pmremGenerator: THREE.PMREMGenerator | null = null;
  private envRT: THREE.WebGLRenderTarget | null = null;

  private rootArchGroup: THREE.Group;
  private stationsGroup: THREE.Group;
  private racksGroup: THREE.Group;

  private keyLight: THREE.DirectionalLight;
  private fillLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private rackPointLight: THREE.PointLight;

  private shadowTex: THREE.CanvasTexture;
  private raycaster = new THREE.Raycaster();
  private pointerDownPos = new THREE.Vector2();
  private pointerNDC = new THREE.Vector2();

  private stations: Map<string, StationRig> = new Map();
  private racks: ServerRackRig[] = [];

  private currentOfficeId: OfficeTierId | null = null;
  private currentCompanyName = '';
  private currentRackCount = -1;
  private currentSelectedUid = 'founder';
  private isTraining = false;
  private dangerPct = 10;
  private serverModeId = 'balansert';
  private visible = true;
  private isSoftwareGl = false;
  private running = false;
  private disposed = false;
  private rafId = 0;
  private clock = new THREE.Clock();
  private elapsed = 0;
  private lastScreenPaint = -1;

  private camTargetPos = new THREE.Vector3(0, 7.6, 10.6);
  private camTargetLook = new THREE.Vector3(0, 0.7, -0.4);
  private camTransitionActive = false;

  private onSelectPerson?: (uid: string) => void;
  private onFallback?: (failed: boolean) => void;
  private resizeObserver: ResizeObserver | null = null;

  private boundPointerDown = (e: PointerEvent) => this.handlePointerDown(e);
  private boundPointerUp = (e: PointerEvent) => this.handlePointerUp(e);
  private boundPointerMove = (e: PointerEvent) => this.handlePointerMove(e);
  private boundContextLost = (e: Event) => {
    e.preventDefault();
    this.running = false;
  };
  private boundContextRestored = () => {
    this.initEnvironment();
    if (this.visible) this.startLoop();
  };

  constructor(container: HTMLElement) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#E9EFF6');
    this.scene.fog = new THREE.Fog('#E9EFF6', 24, 52);

    const width = Math.max(320, container.clientWidth || 640);
    const height = Math.max(260, container.clientHeight || 340);
    this.camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 100);
    this.camera.position.copy(this.camTargetPos);

    this.shadowTex = makeContactShadowTexture();
    this.rootArchGroup = new THREE.Group();
    this.stationsGroup = new THREE.Group();
    this.racksGroup = new THREE.Group();
    this.scene.add(this.rootArchGroup, this.stationsGroup, this.racksGroup);

    // Three-point + studio IBL lighting
    this.hemiLight = new THREE.HemisphereLight('#E6F0FF', '#D6CCBE', 0.85);
    this.hemiLight.position.set(0, 14, 0);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight('#FFF7EA', 2.05);
    this.keyLight.position.set(7.5, 13.5, 8.5);
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.camera.near = 1;
    this.keyLight.shadow.camera.far = 36;
    this.keyLight.shadow.camera.left = -11;
    this.keyLight.shadow.camera.right = 11;
    this.keyLight.shadow.camera.top = 11;
    this.keyLight.shadow.camera.bottom = -11;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.normalBias = 0.02;
    this.scene.add(this.keyLight);

    this.fillLight = new THREE.DirectionalLight('#C9DCFF', 0.65);
    this.fillLight.position.set(-8, 7, -6);
    this.scene.add(this.fillLight);

    this.rackPointLight = new THREE.PointLight('#22C55E', 1.4, 8, 2);
    this.rackPointLight.position.set(4.5, 1.8, -3.5);
    this.scene.add(this.rackPointLight);

    this.initRenderer(width, height);
  }

  private initRenderer(width: number, height: number): void {
    try {
      const probe = document.createElement('canvas');
      const probeGl = (probe.getContext('webgl2') || probe.getContext('webgl')) as WebGLRenderingContext | null;
      if (!probeGl) {
        this.onFallback?.(true);
        return;
      }
      this.isSoftwareGl = detectSoftwareGl(probeGl);

      const renderer = new THREE.WebGLRenderer({
        antialias: !this.isSoftwareGl,
        powerPreference: 'high-performance',
        alpha: false
      });
      renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(width, height);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.05;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.shadowMap.enabled = !this.isSoftwareGl;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.keyLight.castShadow = !this.isSoftwareGl;

      renderer.domElement.style.display = 'block';
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      renderer.domElement.style.outline = 'none';
      renderer.domElement.setAttribute('aria-label', 'Interaktivt 3D-kontor');

      this.container.innerHTML = '';
      this.container.appendChild(renderer.domElement);
      this.renderer = renderer;

      this.initEnvironment();

      const controls = new OrbitControls(this.camera, renderer.domElement);
      controls.target.copy(this.camTargetLook);
      controls.enableDamping = !this.isSoftwareGl;
      controls.dampingFactor = 0.08;
      controls.minDistance = 4.0;
      controls.maxDistance = 21.0;
      controls.minPolarAngle = 0.25;
      controls.maxPolarAngle = Math.PI / 2 - 0.08;
      controls.enablePan = true;
      controls.addEventListener('start', () => {
        this.camTransitionActive = false;
      });
      controls.update();
      this.controls = controls;

      renderer.domElement.addEventListener('pointerdown', this.boundPointerDown);
      renderer.domElement.addEventListener('pointerup', this.boundPointerUp);
      renderer.domElement.addEventListener('pointermove', this.boundPointerMove);
      renderer.domElement.addEventListener('webglcontextlost', this.boundContextLost);
      renderer.domElement.addEventListener('webglcontextrestored', this.boundContextRestored);

      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(() => this.handleResize());
        this.resizeObserver.observe(this.container);
      }
      this.onFallback?.(false);
    } catch {
      this.onFallback?.(true);
    }
  }

  private initEnvironment(): void {
    if (!this.renderer) return;
    try {
      this.envRT?.dispose();
      this.pmremGenerator?.dispose();
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      pmrem.compileEquirectangularShader();
      const envScene = new RoomEnvironment();
      const rt = pmrem.fromScene(envScene, 0.04);
      this.scene.environment = rt.texture;
      this.envRT = rt;
      this.pmremGenerator = pmrem;
      envScene.dispose();
    } catch {
      // Safe fallback if PMREM fails
    }
  }

  private handleResize(): void {
    if (!this.renderer) return;
    const width = Math.max(280, this.container.clientWidth || 640);
    const height = Math.max(240, this.container.clientHeight || 340);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  private handlePointerDown(e: PointerEvent): void {
    this.pointerDownPos.set(e.clientX, e.clientY);
  }

  private handlePointerMove(e: PointerEvent): void {
    if (!this.renderer || !this.visible) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNDC, this.camera);
    const hitTargets = Array.from(this.stations.values()).map((s) => s.hitMesh);
    const hits = this.raycaster.intersectObjects(hitTargets, false);
    this.renderer.domElement.style.cursor = hits.length > 0 ? 'pointer' : 'grab';
  }

  private handlePointerUp(e: PointerEvent): void {
    if (!this.renderer || !this.visible) return;
    const dx = e.clientX - this.pointerDownPos.x;
    const dy = e.clientY - this.pointerDownPos.y;
    if (Math.hypot(dx, dy) > 8) return;

    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNDC, this.camera);
    const hitTargets = Array.from(this.stations.values()).map((s) => s.hitMesh);
    const hits = this.raycaster.intersectObjects(hitTargets, false);
    if (hits.length > 0) {
      const uid = hits[0].object.userData?.uid as string | undefined;
      if (uid) {
        this.currentSelectedUid = uid;
        this.focusPerson(uid);
        this.onSelectPerson?.(uid);
      }
    }
  }

  public setCameraPreset(preset: CameraPresetId): void {
    const tier = this.currentOfficeId || 'garasjen';
    const scale = tier === 'garasjen' ? 0.78 : tier === 'coworking' ? 0.95 : tier === 'kontoretasje' ? 1.12 : 1.28;
    if (preset === 'oversikt') {
      this.camTargetPos.set(0, 6.8 * scale, 9.6 * scale);
      this.camTargetLook.set(0, 0.7, -0.5);
    } else if (preset === 'pulter') {
      this.camTargetPos.set(-1.6 * scale, 4.2 * scale, 6.4 * scale);
      this.camTargetLook.set(-0.2, 0.9, 0.2);
    } else if (preset === 'serverrom') {
      const rx = tier === 'garasjen' ? 2.6 : tier === 'coworking' ? 4.2 : 5.4;
      const rz = tier === 'garasjen' ? -2.2 : tier === 'coworking' ? -3.0 : -4.2;
      this.camTargetPos.set(rx - 2.6, 3.3, rz + 4.4);
      this.camTargetLook.set(rx, 1.2, rz);
    }
    this.camTransitionActive = true;
  }

  public focusPerson(uid: string): void {
    const st = this.stations.get(uid);
    if (!st) return;
    const p = st.baseWorldPos;
    this.camTargetLook.set(p.x, 1.0, p.z);
    this.camTargetPos.set(p.x + 1.8, 3.6, p.z + 4.0);
    this.camTransitionActive = true;
  }

  public sync(payload: OfficeSyncPayload): void {
    this.onSelectPerson = payload.onSelectPerson;
    this.onFallback = payload.onFallback;
    if (!this.renderer) {
      this.onFallback?.(true);
      return;
    }

    this.visible = payload.visible;
    this.currentSelectedUid = payload.selectedUid || 'founder';
    this.isTraining = Boolean(payload.isTraining);
    this.dangerPct = payload.dangerPct || 0;
    this.serverModeId = payload.serverModeId || 'balansert';

    const needsArchRebuild =
      this.currentOfficeId !== payload.officeId ||
      this.currentCompanyName !== payload.companyName;

    if (needsArchRebuild) {
      this.rebuildArchitecture(payload.officeId, payload.officeName, payload.companyName);
      if (this.currentOfficeId !== payload.officeId) {
        this.currentOfficeId = payload.officeId;
        this.setCameraPreset('oversikt');
      }
      this.currentOfficeId = payload.officeId;
      this.currentCompanyName = payload.companyName;
    }

    const targetRacks = this.computeTargetRacks(payload.officeId, payload.compute, payload.serverModeId);
    if (targetRacks !== this.currentRackCount || needsArchRebuild) {
      this.rebuildServerRacks(payload.officeId, targetRacks);
      this.currentRackCount = targetRacks;
    }

    this.syncStations(payload.officeId, payload.people);

    if (this.visible && this.container.clientWidth > 0 && this.container.clientHeight > 0) {
      this.handleResize();
    }

    if (this.visible && !this.running) {
      this.startLoop();
    } else if (!this.visible && this.running) {
      this.stopLoop();
    } else if (this.visible) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  private computeTargetRacks(officeId: OfficeTierId, compute: number, serverModeId: string): number {
    const maxRacks = officeId === 'garasjen' ? 2 : officeId === 'coworking' ? 4 : officeId === 'kontoretasje' ? 6 : 8;
    const extra = serverModeId === 'turbolading' ? 1 : 0;
    return Math.max(1, Math.min(maxRacks, 1 + Math.floor(Math.max(0, compute - 10) / 30) + extra));
  }

  private rebuildArchitecture(officeId: OfficeTierId, officeName: string, companyName: string): void {
    disposeObjectTree(this.rootArchGroup);
    this.rootArchGroup.clear();

    const specs: Record<OfficeTierId, { w: number; d: number; floorColor: string; wallColor: string; trimColor: string; bg: string }> = {
      garasjen: { w: 9.2, d: 7.4, floorColor: '#CBD5E1', wallColor: '#E2E8F0', trimColor: '#64748B', bg: '#E6ECF3' },
      coworking: { w: 12.2, d: 9.2, floorColor: '#D6B892', wallColor: '#F1F5F9', trimColor: '#475569', bg: '#EAEFF6' },
      kontoretasje: { w: 14.8, d: 10.8, floorColor: '#E2E8F0', wallColor: '#F8FAFC', trimColor: '#334155', bg: '#EBF1F8' },
      hovedkvarter: { w: 17.6, d: 12.6, floorColor: '#DFC9A8', wallColor: '#F8FAFC', trimColor: '#1E293B', bg: '#E7EEF6' }
    };
    const s = specs[officeId];
    this.scene.background = new THREE.Color(s.bg);
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.set(s.bg);
    }

    // Floor slab (top surface flush at y = 0)
    const floorMat = new THREE.MeshStandardMaterial({
      color: s.floorColor,
      roughness: officeId === 'garasjen' ? 0.88 : 0.62,
      metalness: 0.04
    });
    const floor = new THREE.Mesh(new THREE.BoxGeometry(s.w, 0.24, s.d), floorMat);
    floor.position.set(0, -0.12, 0);
    floor.receiveShadow = true;
    this.rootArchGroup.add(floor);

    // Subtle carpet / zoning rug under desk bay
    const rugColor = officeId === 'garasjen' ? '#94A3B8' : officeId === 'coworking' ? '#93C5FD' : officeId === 'kontoretasje' ? '#CBD5E1' : '#334155';
    const rugMat = new THREE.MeshStandardMaterial({ color: rugColor, roughness: 0.92, metalness: 0.0 });
    const rug = new THREE.Mesh(new THREE.BoxGeometry(s.w * 0.66, 0.02, s.d * 0.62), rugMat);
    rug.position.set(-0.6, 0.01, 0.4);
    rug.receiveShadow = true;
    this.rootArchGroup.add(rug);

    // Back wall & left wall (cutaway architectural studio style so front-right stays unobstructed)
    const wallH = officeId === 'garasjen' ? 3.1 : officeId === 'hovedkvarter' ? 3.9 : 3.4;
    const wallMat = new THREE.MeshStandardMaterial({ color: s.wallColor, roughness: 0.8, metalness: 0.02 });
    const trimMat = new THREE.MeshStandardMaterial({ color: s.trimColor, roughness: 0.45, metalness: 0.25 });

    const backWall = new THREE.Mesh(new THREE.BoxGeometry(s.w, wallH, 0.2), wallMat);
    backWall.position.set(0, wallH / 2, -s.d / 2);
    backWall.receiveShadow = true;
    this.rootArchGroup.add(backWall);

    const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.2, wallH, s.d), wallMat);
    leftWall.position.set(-s.w / 2, wallH / 2, 0);
    leftWall.receiveShadow = true;
    this.rootArchGroup.add(leftWall);

    // Baseboards
    const backBase = new THREE.Mesh(new THREE.BoxGeometry(s.w, 0.14, 0.23), trimMat);
    backBase.position.set(0, 0.07, -s.d / 2);
    this.rootArchGroup.add(backBase);

    // Company wall plaque (CanvasTexture)
    const plaqueTex = paintSignCanvas(companyName, officeName);
    const plaque = new THREE.Mesh(
      new THREE.PlaneGeometry(3.4, 0.85),
      new THREE.MeshStandardMaterial({ map: plaqueTex, roughness: 0.35, metalness: 0.15 })
    );
    plaque.position.set(-1.1, wallH * 0.64, -s.d / 2 + 0.12);
    this.rootArchGroup.add(plaque);

    // Tier-specific architectural landmarks
    if (officeId === 'garasjen') {
      // Garage roller door slats + cardboard storage boxes + industrial shelf
      const doorMat = new THREE.MeshStandardMaterial({ color: '#94A3B8', roughness: 0.5, metalness: 0.45 });
      for (let i = 0; i < 6; i++) {
        const slat = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.32, 0.08), doorMat);
        slat.position.set(-2.3, 0.24 + i * 0.35, -s.d / 2 + 0.13);
        this.rootArchGroup.add(slat);
      }
      const boxMat = new THREE.MeshStandardMaterial({ color: '#C89D6C', roughness: 0.85 });
      const b1 = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.55, 0.6), boxMat);
      b1.position.set(-3.7, 0.275, -s.d / 2 + 0.6);
      b1.castShadow = true;
      const b2 = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.42, 0.5), boxMat);
      b2.position.set(-3.65, 0.76, -s.d / 2 + 0.6);
      b2.rotation.y = 0.25;
      b2.castShadow = true;
      this.rootArchGroup.add(b1, b2);
    } else {
      // Panoramic window frame on left wall
      const glassMat = new THREE.MeshPhysicalMaterial({
        color: '#DBEAFE',
        roughness: 0.08,
        metalness: 0.05,
        transparent: true,
        opacity: 0.45
      });
      const win = new THREE.Mesh(new THREE.BoxGeometry(0.06, wallH * 0.56, s.d * 0.58), glassMat);
      win.position.set(-s.w / 2 + 0.12, wallH * 0.54, 0.2);
      this.rootArchGroup.add(win);

      // Whiteboard on back wall
      const wb = new THREE.Mesh(
        new THREE.BoxGeometry(2.3, 1.15, 0.05),
        new THREE.MeshStandardMaterial({ color: '#FFFFFF', roughness: 0.25, metalness: 0.05 })
      );
      wb.position.set(-3.6, 1.7, -s.d / 2 + 0.12);
      this.rootArchGroup.add(wb);

      // Potted plants
      const potPositions = officeId === 'coworking'
        ? [[-s.w / 2 + 0.7, -s.d / 2 + 0.7]]
        : [[-s.w / 2 + 0.75, -s.d / 2 + 0.8], [-s.w / 2 + 0.75, s.d / 2 - 0.8]];
      const potMat = new THREE.MeshStandardMaterial({ color: '#E2E8F0', roughness: 0.7 });
      const leafMat = new THREE.MeshStandardMaterial({ color: '#15803D', roughness: 0.65 });
      for (const [px, pz] of potPositions) {
        const plantGroup = new THREE.Group();
        plantGroup.position.set(px, 0, pz);
        const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.18, 0.42, 12), potMat);
        pot.position.y = 0.21;
        pot.castShadow = true;
        const crown1 = new THREE.Mesh(new THREE.DodecahedronGeometry(0.32, 0), leafMat);
        crown1.position.y = 0.62;
        crown1.castShadow = true;
        const crown2 = new THREE.Mesh(new THREE.DodecahedronGeometry(0.22, 0), leafMat);
        crown2.position.set(0.14, 0.86, 0.08);
        plantGroup.add(pot, crown1, crown2);
        this.rootArchGroup.add(plantGroup);
      }

      if (officeId === 'kontoretasje' || officeId === 'hovedkvarter') {
        // Glass partition framing the server room zone on back-right
        const glassWall = new THREE.Mesh(
          new THREE.BoxGeometry(0.06, wallH * 0.82, s.d * 0.42),
          glassMat
        );
        glassWall.position.set(s.w * 0.19, wallH * 0.41, -s.d * 0.27);
        this.rootArchGroup.add(glassWall);
      }

      if (officeId === 'hovedkvarter') {
        // Acoustic wood slats behind plaque + lounge sofa on front-left
        const slatMat = new THREE.MeshStandardMaterial({ color: '#B48356', roughness: 0.62 });
        for (let i = 0; i < 12; i++) {
          const slat = new THREE.Mesh(new THREE.BoxGeometry(0.08, wallH * 0.85, 0.05), slatMat);
          slat.position.set(-2.9 + i * 0.34, wallH * 0.43, -s.d / 2 + 0.105);
          this.rootArchGroup.add(slat);
        }
        const sofaMat = new THREE.MeshStandardMaterial({ color: '#1E3A8A', roughness: 0.78 });
        const sofaBase = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.42, 0.85), sofaMat);
        sofaBase.position.set(-s.w / 2 + 1.5, 0.21, s.d / 2 - 1.1);
        sofaBase.castShadow = true;
        const sofaBack = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.48, 0.22), sofaMat);
        sofaBack.position.set(-s.w / 2 + 1.5, 0.56, s.d / 2 - 0.78);
        this.rootArchGroup.add(sofaBase, sofaBack);
      }
    }
  }

  private rebuildServerRacks(officeId: OfficeTierId, count: number): void {
    disposeObjectTree(this.racksGroup);
    this.racksGroup.clear();
    this.racks = [];

    const anchorX = officeId === 'garasjen' ? 2.8 : officeId === 'coworking' ? 4.2 : officeId === 'kontoretasje' ? 5.2 : 6.2;
    const anchorZ = officeId === 'garasjen' ? -2.2 : officeId === 'coworking' ? -3.0 : officeId === 'kontoretasje' ? -3.8 : -4.5;
    this.rackPointLight.position.set(anchorX - 0.8, 1.9, anchorZ + 0.8);

    const chassisMat = new THREE.MeshStandardMaterial({ color: '#1E293B', roughness: 0.38, metalness: 0.68 });
    const bayMat = new THREE.MeshStandardMaterial({ color: '#0F172A', roughness: 0.55, metalness: 0.45 });

    for (let i = 0; i < count; i++) {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const rg = new THREE.Group();
      rg.position.set(anchorX - col * 1.05, 0, anchorZ + row * 1.1);
      rg.rotation.y = -0.32;

      const body = new THREE.Mesh(new THREE.BoxGeometry(0.78, 1.85, 0.68), chassisMat);
      body.position.y = 0.925;
      body.castShadow = true;
      body.receiveShadow = true;
      rg.add(body);

      const shadow = new THREE.Mesh(
        new THREE.PlaneGeometry(1.1, 1.0),
        new THREE.MeshBasicMaterial({ map: this.shadowTex, transparent: true, depthWrite: false })
      );
      shadow.rotation.x = -Math.PI / 2;
      shadow.position.y = 0.012;
      rg.add(shadow);

      const leds: THREE.Mesh[] = [];
      for (let b = 0; b < 5; b++) {
        const y = 0.34 + b * 0.31;
        const slot = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.21, 0.04), bayMat);
        slot.position.set(0, y, 0.345);
        rg.add(slot);

        const ledMat = new THREE.MeshStandardMaterial({
          color: '#22C55E',
          emissive: '#22C55E',
          emissiveIntensity: 1.5,
          roughness: 0.2
        });
        const led = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.05, 0.02), ledMat);
        led.position.set(-0.22, y, 0.37);
        rg.add(led);
        leds.push(led);
      }

      this.racksGroup.add(rg);
      this.racks.push({ group: rg, leds, phaseOffset: i * 0.9 });
    }
  }

  private getDeskLayout(officeId: OfficeTierId, seatIndex: number): { pos: THREE.Vector3; rotY: number } {
    const cols = officeId === 'garasjen' ? 2 : officeId === 'coworking' ? 3 : 4;
    const col = seatIndex % cols;
    const row = Math.floor(seatIndex / cols);

    const spacingX = officeId === 'garasjen' ? 2.55 : officeId === 'coworking' ? 2.55 : 2.62;
    const spacingZ = officeId === 'garasjen' ? 2.25 : 2.38;
    const offsetX = officeId === 'garasjen' ? -1.4 : officeId === 'coworking' ? -1.5 : -1.85;
    const startZ = officeId === 'garasjen' ? -1.1 : officeId === 'coworking' ? -1.7 : -2.2;

    const x = offsetX + (col - (cols - 1) / 2) * spacingX;
    const z = startZ + row * spacingZ;
    // Slight chevron angle so we always see the person's face, outfit, AND angled monitors
    const rotY = col < cols / 2 ? 0.42 : -0.42;
    return { pos: new THREE.Vector3(x, 0, z), rotY };
  }

  private syncStations(officeId: OfficeTierId, people: OfficePerson3D[]): void {
    const activeUids = new Set(people.map((p) => p.uid));

    for (const [uid, rig] of this.stations.entries()) {
      if (!activeUids.has(uid)) {
        this.stationsGroup.remove(rig.group);
        disposeObjectTree(rig.group);
        this.stations.delete(uid);
      }
    }

    people.forEach((person, idx) => {
      const layout = this.getDeskLayout(officeId, idx);
      const sig = [
        person.uid,
        person.roleId,
        person.name,
        person.figur?.hud,
        person.figur?.haarStil,
        person.figur?.haarFarge,
        person.figur?.klaerFarge,
        person.figur?.antrekk,
        person.figur?.merkeFarge,
        String(person.figur?.briller),
        String(idx)
      ].join('|');

      const existing = this.stations.get(person.uid);
      if (existing && existing.signature === sig) {
        existing.person = person;
        existing.seatIndex = idx;
        existing.group.position.copy(layout.pos);
        existing.group.rotation.y = layout.rotY;
        existing.baseWorldPos.copy(layout.pos);
        return;
      }

      if (existing) {
        this.stationsGroup.remove(existing.group);
        disposeObjectTree(existing.group);
        this.stations.delete(person.uid);
      }

      const rig = this.buildUniqueStation(person, idx, layout.pos, layout.rotY, sig);
      this.stationsGroup.add(rig.group);
      this.stations.set(person.uid, rig);
    });
  }

  private buildUniqueStation(
    person: OfficePerson3D,
    seatIndex: number,
    worldPos: THREE.Vector3,
    rotY: number,
    signature: string
  ): StationRig {
    const seed = hashString(person.uid + '_' + person.name + '_' + seatIndex);
    const fig: PersonFigurSpec = {
      hud: person.figur?.hud || '#F2C7A5',
      haarStil: person.figur?.haarStil || 'kort',
      haarFarge: person.figur?.haarFarge || '#334155',
      klaerFarge: person.figur?.klaerFarge || '#1D4ED8',
      briller: Boolean(person.figur?.briller),
      antrekk: person.figur?.antrekk || 'crewneck',
      merkeFarge: person.figur?.merkeFarge || '#F59E0B'
    };

    const g = new THREE.Group();
    g.position.copy(worldPos);
    g.rotation.y = rotY;

    // Contact shadow grounding
    const contactShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.15, 1.95),
      new THREE.MeshBasicMaterial({ map: this.shadowTex, transparent: true, depthWrite: false })
    );
    contactShadow.rotation.x = -Math.PI / 2;
    contactShadow.position.y = 0.015;
    g.add(contactShadow);

    // Interactive selection floor ring
    const selectionRing = new THREE.Mesh(
      new THREE.RingGeometry(0.95, 1.08, 32),
      new THREE.MeshBasicMaterial({ color: '#1D4ED8', side: THREE.DoubleSide, transparent: true, opacity: 0.0 })
    );
    selectionRing.rotation.x = -Math.PI / 2;
    selectionRing.position.y = 0.022;
    g.add(selectionRing);

    // Desk assembly (sits flush at y = 0, desk top y = 0.74)
    const deskTopColor = person.isFounder ? '#B98455' : (seatIndex % 2 === 0 ? '#E8D8C3' : '#F1F5F9');
    const deskTopMat = new THREE.MeshStandardMaterial({ color: deskTopColor, roughness: 0.55, metalness: 0.05 });
    const legMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.4, metalness: 0.65 });

    const deskTop = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.06, 0.76), deskTopMat);
    deskTop.position.set(0, 0.73, 0.26);
    deskTop.castShadow = true;
    deskTop.receiveShadow = true;
    g.add(deskTop);

    const legPositions: [number, number][] = [[-0.68, -0.05], [0.68, -0.05], [-0.68, 0.57], [0.68, 0.57]];
    for (const [lx, lz] of legPositions) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.70, 8), legMat);
      leg.position.set(lx, 0.35, lz);
      leg.castShadow = true;
      g.add(leg);
    }

    // Ergonomic Chair (seated at z = -0.38 facing +Z)
    const chairColor = person.isFounder ? '#1D4ED8' : CHAIR_COLORS[(seed + seatIndex) % CHAIR_COLORS.length];
    const chairFabricMat = new THREE.MeshStandardMaterial({ color: chairColor, roughness: 0.75 });
    const chairGroup = new THREE.Group();
    chairGroup.position.set(0, 0, -0.40);

    const wheelStar = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.28, 0.05, 5), legMat);
    wheelStar.position.y = 0.04;
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.38, 8), legMat);
    stem.position.y = 0.24;
    const seatCushion = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.07, 0.44), chairFabricMat);
    seatCushion.position.y = 0.45;
    seatCushion.castShadow = true;
    const backRest = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.50, 0.07), chairFabricMat);
    backRest.position.set(0, 0.74, -0.20);
    backRest.castShadow = true;
    chairGroup.add(wheelStar, stem, seatCushion, backRest);
    g.add(chairGroup);

    // Keyboard & Mouse on desk
    const kb = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.02, 0.14),
      new THREE.MeshStandardMaterial({ color: '#1E293B', roughness: 0.4, metalness: 0.3 })
    );
    kb.position.set(0, 0.77, 0.08);
    const mousePad = new THREE.Mesh(
      new THREE.BoxGeometry(0.18, 0.008, 0.16),
      new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.85 })
    );
    mousePad.position.set(0.32, 0.764, 0.08);
    g.add(kb, mousePad);

    // Side-angled Dual / Unique Monitors (placed so they never obscure the worker's face!)
    const screenCanvases: StationRig['screenCanvases'] = [];
    const buildMonitor = (mx: number, mz: number, ry: number, mw: number, mh: number, vertical = false) => {
      const mGroup = new THREE.Group();
      mGroup.position.set(mx, 0.76, mz);
      mGroup.rotation.y = ry;
      const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.04, 0.16, 8), legMat);
      stand.position.y = 0.08;
      const frame = new THREE.Mesh(
        new THREE.BoxGeometry(mw + 0.04, mh + 0.04, 0.03),
        new THREE.MeshStandardMaterial({ color: '#0F172A', roughness: 0.35, metalness: 0.5 })
      );
      frame.position.y = 0.16 + mh / 2;
      frame.castShadow = true;

      const c = document.createElement('canvas');
      c.width = vertical ? 96 : 160;
      c.height = vertical ? 140 : 108;
      const ctx = c.getContext('2d')!;
      paintScreenTexture(ctx, person.roleId, seed, 0, this.isTraining, person.status === 'pause');
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      screenCanvases.push({ canvas: c, ctx, tex, roleId: person.roleId });

      const screenPlane = new THREE.Mesh(
        new THREE.PlaneGeometry(mw, mh),
        new THREE.MeshStandardMaterial({ map: tex, emissive: '#FFFFFF', emissiveMap: tex, emissiveIntensity: 0.45, roughness: 0.25 })
      );
      screenPlane.position.set(0, 0.16 + mh / 2, -0.017);
      screenPlane.rotation.y = Math.PI;
      mGroup.add(stand, frame, screenPlane);
      g.add(mGroup);
    };

    // Role-specific workstation hardware layout (kept off-center to leave head/face clear!)
    if (person.roleId === 'ux_designer') {
      buildMonitor(-0.42, 0.42, -0.35, 0.56, 0.34);
      // Drawing tablet tilted on desk
      const tablet = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, 0.025, 0.22),
        new THREE.MeshStandardMaterial({ color: '#1E293B', roughness: 0.3, metalness: 0.4 })
      );
      tablet.position.set(0.38, 0.78, 0.18);
      tablet.rotation.x = -0.18;
      g.add(tablet);
    } else if (person.roleId === 'ml_arkitekt') {
      buildMonitor(-0.46, 0.42, -0.38, 0.30, 0.42, true);
      buildMonitor(0.46, 0.42, 0.38, 0.50, 0.32);
    } else if (person.roleId === 'sikkerhetsekspert') {
      buildMonitor(-0.46, 0.40, -0.40, 0.44, 0.30);
      buildMonitor(0.46, 0.40, 0.40, 0.44, 0.30);
    } else if (person.isFounder) {
      buildMonitor(-0.44, 0.43, -0.34, 0.54, 0.34);
      buildMonitor(0.44, 0.43, 0.34, 0.48, 0.32);
      // AI orb prototype on founder's desk
      const orb = new THREE.Mesh(
        new THREE.IcosahedronGeometry(0.075, 1),
        new THREE.MeshStandardMaterial({ color: '#3B82F6', emissive: '#1D4ED8', emissiveIntensity: 0.6, roughness: 0.2, metalness: 0.6 })
      );
      orb.position.set(0, 0.84, 0.42);
      g.add(orb);
    } else {
      buildMonitor(-0.42, 0.42, -0.36, 0.48, 0.32);
      if (seatIndex % 2 === 0) {
        buildMonitor(0.44, 0.44, 0.36, 0.38, 0.28);
      }
    }

    // Unique coffee mug + role prop on desk
    const mugColor = MUG_COLORS[(seed + seatIndex) % MUG_COLORS.length];
    const mugX = person.roleId === 'ux_designer' ? -0.58 : 0.54;
    const mug = new THREE.Mesh(
      new THREE.CylinderGeometry(0.042, 0.036, 0.095, 10),
      new THREE.MeshStandardMaterial({ color: mugColor, roughness: 0.35 })
    );
    mug.position.set(mugX, 0.808, 0.14);
    mug.castShadow = true;
    g.add(mug);

    const mugSteam = new THREE.Mesh(
      new THREE.SphereGeometry(0.032, 8, 8),
      new THREE.MeshBasicMaterial({ color: '#FFFFFF', transparent: true, opacity: 0.0 })
    );
    mugSteam.position.set(mugX, 0.92, 0.14);
    g.add(mugSteam);

    // Extra unique desk prop based on role / seed
    if (person.roleId === 'jurist') {
      const book1 = new THREE.Mesh(new THREE.BoxGeometry(0.20, 0.045, 0.26), new THREE.MeshStandardMaterial({ color: '#7F1D1D', roughness: 0.7 }));
      book1.position.set(0.50, 0.785, 0.38);
      const book2 = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.04, 0.24), new THREE.MeshStandardMaterial({ color: '#1E3A8A', roughness: 0.7 }));
      book2.position.set(0.50, 0.825, 0.38);
      book2.rotation.y = 0.16;
      g.add(book1, book2);
    } else if (seed % 3 === 0) {
      // Mini desk succulent
      const miniPot = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.045, 0.08, 8), new THREE.MeshStandardMaterial({ color: '#E2E8F0', roughness: 0.6 }));
      miniPot.position.set(-0.62, 0.80, 0.20);
      const miniPlant = new THREE.Mesh(new THREE.DodecahedronGeometry(0.065, 0), new THREE.MeshStandardMaterial({ color: '#10B981', roughness: 0.65 }));
      miniPlant.position.set(-0.62, 0.86, 0.20);
      g.add(miniPot, miniPlant);
    } else if (seed % 3 === 1) {
      // Desk notebook / rubber duck / pen cup
      const pad = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.018, 0.24), new THREE.MeshStandardMaterial({ color: fig.merkeFarge, roughness: 0.7 }));
      pad.position.set(-0.56, 0.77, 0.18);
      pad.rotation.y = 0.2;
      g.add(pad);
    }

    // Status beacon disc floating subtly behind desk corner
    const statusBeacon = new THREE.Mesh(
      new THREE.SphereGeometry(0.065, 12, 12),
      new THREE.MeshStandardMaterial({ color: '#10B981', emissive: '#10B981', emissiveIntensity: 0.8, roughness: 0.25 })
    );
    statusBeacon.position.set(0, 1.72, -0.38);
    statusBeacon.visible = false;
    g.add(statusBeacon);

    // =========================================================================
    // UNIQUE 3D ARTICULATED WORKER AT DESK (Composite 10+ Parts)
    // =========================================================================
    const charRoot = new THREE.Group();
    charRoot.position.set(0, 0.49, -0.36);

    const skinMat = new THREE.MeshStandardMaterial({ color: fig.hud, roughness: 0.62 });
    const clothMat = new THREE.MeshStandardMaterial({ color: fig.klaerFarge, roughness: 0.72 });
    const accentMat = new THREE.MeshStandardMaterial({ color: fig.merkeFarge, roughness: 0.45 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: seatIndex % 2 === 0 ? '#1E293B' : '#334155', roughness: 0.8 });
    const hairMat = new THREE.MeshStandardMaterial({ color: fig.haarFarge, roughness: 0.78 });
    const darkMat = new THREE.MeshStandardMaterial({ color: '#0F172A', roughness: 0.35, metalness: 0.2 });

    // Seated hips & thighs
    const pelvis = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.12, 0.26), pantsMat);
    pelvis.position.set(0, 0.04, 0);
    const leftThigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.068, 0.22, 4, 8), pantsMat);
    leftThigh.rotation.x = Math.PI / 2;
    leftThigh.position.set(-0.095, 0.04, 0.16);
    const rightThigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.068, 0.22, 4, 8), pantsMat);
    rightThigh.rotation.x = Math.PI / 2;
    rightThigh.position.set(0.095, 0.04, 0.16);
    charRoot.add(pelvis, leftThigh, rightThigh);

    // Articulated upper torso
    const upperTorso = new THREE.Group();
    upperTorso.position.set(0, 0.10, 0);

    const chest = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.38, 0.22), clothMat);
    chest.position.set(0, 0.19, 0);
    chest.castShadow = true;
    upperTorso.add(chest);

    // Unique outfit details (blazer lapel, hoodie hood/strings, vest, turtleneck)
    if (fig.antrekk === 'blazer' || fig.antrekk === 'dress') {
      const shirtV = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.24, 0.02), new THREE.MeshStandardMaterial({ color: '#FFFFFF', roughness: 0.5 }));
      shirtV.position.set(0, 0.24, 0.11);
      const tie = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.20, 0.025), accentMat);
      tie.position.set(0, 0.22, 0.12);
      upperTorso.add(shirtV, tie);
    } else if (fig.antrekk === 'hettegense') {
      const hood = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.042, 8, 14), clothMat);
      hood.rotation.x = Math.PI / 2 + 0.25;
      hood.position.set(0, 0.38, -0.04);
      upperTorso.add(hood);
    } else if (fig.antrekk === 'vest') {
      const collar = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.06, 0.23), new THREE.MeshStandardMaterial({ color: '#F8FAFC', roughness: 0.6 }));
      collar.position.set(0, 0.36, 0);
      const badge = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.045, 0.02), accentMat);
      badge.position.set(0.09, 0.27, 0.115);
      upperTorso.add(collar, badge);
    } else if (fig.antrekk === 'hals') {
      const turtle = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.09, 0.09, 12), clothMat);
      turtle.position.set(0, 0.40, 0);
      upperTorso.add(turtle);
    } else {
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.345, 0.06, 0.225), accentMat);
      stripe.position.set(0, 0.22, 0);
      upperTorso.add(stripe);
    }

    // Neck + Head Group
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.44, 0.01);

    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.062, 0.10, 10), skinMat);
    neck.position.y = -0.02;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.145, 16, 14), skinMat);
    head.scale.set(0.96, 1.08, 0.98);
    head.position.y = 0.12;
    head.castShadow = true;
    headGroup.add(neck, head);

    // Ears
    const earGeo = new THREE.SphereGeometry(0.032, 8, 8);
    const leftEar = new THREE.Mesh(earGeo, skinMat);
    leftEar.position.set(-0.142, 0.11, 0);
    const rightEar = new THREE.Mesh(earGeo, skinMat);
    rightEar.position.set(0.142, 0.11, 0);
    headGroup.add(leftEar, rightEar);

    // Eyes + Nose
    const eyeGeo = new THREE.SphereGeometry(0.018, 8, 8);
    const leftEye = new THREE.Mesh(eyeGeo, darkMat);
    leftEye.position.set(-0.052, 0.13, 0.132);
    const rightEye = new THREE.Mesh(eyeGeo, darkMat);
    rightEye.position.set(0.052, 0.13, 0.132);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.022, 0.05, 6), skinMat);
    nose.rotation.x = Math.PI / 2;
    nose.position.set(0, 0.10, 0.148);
    headGroup.add(leftEye, rightEye, nose);

    // Glasses (if briller)
    if (fig.briller) {
      const rimGeo = new THREE.TorusGeometry(0.036, 0.007, 6, 14);
      const lRim = new THREE.Mesh(rimGeo, darkMat);
      lRim.position.set(-0.052, 0.13, 0.145);
      const rRim = new THREE.Mesh(rimGeo, darkMat);
      rRim.position.set(0.052, 0.13, 0.145);
      const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.009, 0.01), darkMat);
      bridge.position.set(0, 0.135, 0.145);
      headGroup.add(lRim, rRim, bridge);
    }

    // 6 Distinct 3D Hair Styles
    if (fig.haarStil === 'lang') {
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.155, 14, 12, 0, Math.PI * 2, 0, Math.PI * 0.62), hairMat);
      cap.position.y = 0.13;
      const backCurtain = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, 0.12), hairMat);
      backCurtain.position.set(0, 0.02, -0.095);
      headGroup.add(cap, backCurtain);
    } else if (fig.haarStil === 'knute') {
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.152, 14, 12, 0, Math.PI * 2, 0, Math.PI * 0.56), hairMat);
      cap.position.y = 0.13;
      const bun = new THREE.Mesh(new THREE.SphereGeometry(0.072, 12, 10), hairMat);
      bun.position.set(0, 0.27, -0.08);
      headGroup.add(cap, bun);
    } else if (fig.haarStil === 'kroller') {
      const puffOffsets: [number, number, number][] = [
        [0, 0.25, 0], [-0.11, 0.21, 0.03], [0.11, 0.21, 0.03],
        [-0.13, 0.14, -0.04], [0.13, 0.14, -0.04], [0, 0.20, -0.11]
      ];
      for (const [px, py, pz] of puffOffsets) {
        const puff = new THREE.Mesh(new THREE.SphereGeometry(0.068, 10, 8), hairMat);
        puff.position.set(px, py, pz);
        headGroup.add(puff);
      }
    } else if (fig.haarStil === 'sideskill') {
      const sweep = new THREE.Mesh(new THREE.SphereGeometry(0.154, 14, 12, 0, Math.PI * 2, 0, Math.PI * 0.54), hairMat);
      sweep.position.set(0.015, 0.135, -0.01);
      sweep.rotation.z = -0.18;
      headGroup.add(sweep);
    } else if (fig.haarStil === 'skallaSkjegg') {
      const beard = new THREE.Mesh(new THREE.SphereGeometry(0.135, 12, 10, 0, Math.PI * 2, Math.PI * 0.55, Math.PI * 0.45), hairMat);
      beard.position.set(0, 0.075, 0.025);
      headGroup.add(beard);
    } else {
      const shortCap = new THREE.Mesh(new THREE.SphereGeometry(0.152, 14, 12, 0, Math.PI * 2, 0, Math.PI * 0.52), hairMat);
      shortCap.position.y = 0.135;
      headGroup.add(shortCap);
    }

    // Unique per-seat accessory (headphones / cap / beanie / lanyard)
    const accType = HEAD_ACCESSORIES[(seed + seatIndex) % HEAD_ACCESSORIES.length];
    if (accType === 'headphones') {
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.162, 0.014, 8, 16, Math.PI), darkMat);
      band.position.set(0, 0.13, 0);
      const cupMat = new THREE.MeshStandardMaterial({ color: fig.merkeFarge, roughness: 0.4 });
      const lCup = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.032, 10), cupMat);
      lCup.rotation.z = Math.PI / 2;
      lCup.position.set(-0.162, 0.11, 0);
      const rCup = lCup.clone();
      rCup.position.set(0.162, 0.11, 0);
      headGroup.add(band, lCup, rCup);
    } else if (accType === 'cap' && fig.haarStil !== 'knute') {
      const capMat = new THREE.MeshStandardMaterial({ color: fig.merkeFarge, roughness: 0.65 });
      const dome = new THREE.Mesh(new THREE.SphereGeometry(0.156, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.44), capMat);
      dome.position.y = 0.145;
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.15, 0.016, 12, 1, false, -Math.PI * 0.4, Math.PI * 0.8), capMat);
      brim.position.set(0, 0.19, 0.08);
      headGroup.add(dome, brim);
    } else if (accType === 'beanie' && fig.haarStil !== 'knute') {
      const beanieMat = new THREE.MeshStandardMaterial({ color: fig.merkeFarge, roughness: 0.88 });
      const beanie = new THREE.Mesh(new THREE.SphereGeometry(0.158, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.48), beanieMat);
      beanie.position.y = 0.155;
      headGroup.add(beanie);
    } else if (accType === 'lanyard') {
      const lanyard = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.012, 6, 12), accentMat);
      lanyard.rotation.x = Math.PI / 2 - 0.55;
      lanyard.position.set(0, 0.30, 0.05);
      upperTorso.add(lanyard);
    }

    upperTorso.add(headGroup);

    // Articulated Typing Arms
    const buildArm = (side: -1 | 1) => {
      const armPivot = new THREE.Group();
      armPivot.position.set(side * 0.21, 0.32, 0.02);
      const upperArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.048, 0.18, 4, 8), clothMat);
      upperArm.position.set(0, -0.09, 0.04);
      upperArm.rotation.x = -0.55;
      const foreArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.042, 0.18, 4, 8), skinMat);
      foreArm.position.set(-side * 0.04, -0.15, 0.20);
      foreArm.rotation.x = -1.35;
      armPivot.add(upperArm, foreArm);
      return armPivot;
    };

    const leftArm = buildArm(-1);
    const rightArm = buildArm(1);
    upperTorso.add(leftArm, rightArm);

    charRoot.add(upperTorso);
    g.add(charRoot);

    // Invisible click target covering desk + worker for easy tapping
    const hitMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1.7, 1.85, 1.55),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    hitMesh.position.set(0, 0.92, -0.04);
    hitMesh.userData.uid = person.uid;
    g.add(hitMesh);

    return {
      uid: person.uid,
      signature,
      group: g,
      hitMesh,
      selectionRing,
      statusBeacon,
      upperTorso,
      headGroup,
      leftArm,
      rightArm,
      mugSteam,
      screenCanvases,
      person,
      seatIndex,
      baseWorldPos: worldPos.clone()
    };
  }

  private startLoop(): void {
    if (this.running || this.disposed) return;
    this.running = true;
    this.clock.start();
    this.rafId = requestAnimationFrame(this.animateLoop);
  }

  private stopLoop(): void {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private animateLoop = (): void => {
    if (!this.running || this.disposed || !this.renderer) return;

    const dt = Math.min(0.05, this.clock.getDelta() || 0.016);
    this.elapsed += dt;

    // Camera preset / focus damping
    if (this.camTransitionActive && this.controls) {
      const alpha = 1 - Math.exp(-5.5 * dt);
      this.camera.position.lerp(this.camTargetPos, alpha);
      this.controls.target.lerp(this.camTargetLook, alpha);
      if (this.camera.position.distanceTo(this.camTargetPos) < 0.03) {
        this.camTransitionActive = false;
      }
    }
    this.controls?.update();

    // Update animated desk workers & selection highlights
    const repaintScreens = this.elapsed - this.lastScreenPaint > (this.isTraining ? 0.16 : 0.45);
    if (repaintScreens) {
      this.lastScreenPaint = this.elapsed;
    }

    for (const st of this.stations.values()) {
      const selected = st.uid === this.currentSelectedUid;
      const ringMat = st.selectionRing.material as THREE.MeshBasicMaterial;
      ringMat.opacity = selected ? (0.68 + Math.sin(this.elapsed * 4) * 0.18) : 0.0;

      const status = st.person.status;
      const speedMult = status === 'boostet' ? 1.85 : status === 'pause' ? 0.2 : status === 'sliten' ? 0.55 : (this.isTraining ? 1.45 : 0.9);
      const t = this.elapsed * speedMult + st.seatIndex * 1.37;

      // Status beacon visibility & color
      const bMat = st.statusBeacon.material as THREE.MeshStandardMaterial;
      if (status === 'boostet') {
        st.statusBeacon.visible = true;
        bMat.color.set('#059669');
        bMat.emissive.set('#10B981');
        st.statusBeacon.position.y = 1.72 + Math.sin(this.elapsed * 4.5) * 0.06;
      } else if (status === 'pause') {
        st.statusBeacon.visible = true;
        bMat.color.set('#D97706');
        bMat.emissive.set('#F59E0B');
        st.statusBeacon.position.y = 1.68 + Math.sin(this.elapsed * 2) * 0.04;
      } else if (status === 'sliten') {
        st.statusBeacon.visible = true;
        bMat.color.set('#DC2626');
        bMat.emissive.set('#EF4444');
        st.statusBeacon.position.y = 1.66 + Math.sin(this.elapsed * 3) * 0.03;
      } else {
        st.statusBeacon.visible = false;
      }

      // Posture & typing animation
      if (status === 'pause') {
        st.upperTorso.rotation.x = THREE.MathUtils.damp(st.upperTorso.rotation.x, -0.18, 6, dt);
        st.headGroup.rotation.y = Math.sin(this.elapsed * 0.9 + st.seatIndex) * 0.25;
        st.leftArm.rotation.x = 0.25;
        st.rightArm.rotation.x = 0.25;
        if (st.mugSteam) {
          (st.mugSteam.material as THREE.MeshBasicMaterial).opacity = 0.45 + Math.sin(this.elapsed * 3) * 0.2;
          st.mugSteam.position.y = 0.92 + ((this.elapsed * 0.14) % 0.16);
        }
      } else {
        const lean = status === 'boostet' ? 0.14 : status === 'sliten' ? 0.20 : 0.06;
        st.upperTorso.rotation.x = THREE.MathUtils.damp(st.upperTorso.rotation.x, lean, 6, dt);
        st.headGroup.rotation.y = Math.sin(t * 1.1) * 0.16;
        st.headGroup.rotation.x = Math.sin(t * 2.2) * 0.04;
        st.leftArm.rotation.x = Math.sin(t * 6.5) * 0.12;
        st.rightArm.rotation.x = Math.sin(t * 6.5 + Math.PI) * 0.12;
        if (st.mugSteam) {
          (st.mugSteam.material as THREE.MeshBasicMaterial).opacity = 0.0;
        }
      }

      if (repaintScreens) {
        for (let i = 0; i < st.screenCanvases.length; i++) {
          const sc = st.screenCanvases[i];
          paintScreenTexture(sc.ctx, sc.roleId, st.seatIndex * 11 + i * 7, this.elapsed, this.isTraining, status === 'pause');
          sc.tex.needsUpdate = true;
        }
      }
    }

    // Update Server Rack LEDs reactive to dangerPct & training state
    const highDanger = this.dangerPct >= 45 || this.serverModeId === 'turbolading';
    const warnDanger = this.dangerPct >= 22 && !highDanger;
    const ledHex = highDanger ? '#EF4444' : warnDanger ? '#F59E0B' : '#22C55E';
    this.rackPointLight.color.set(ledHex);
    this.rackPointLight.intensity = this.isTraining ? (1.5 + Math.sin(this.elapsed * 6) * 0.5) : 0.85;

    for (const rack of this.racks) {
      rack.leds.forEach((led, idx) => {
        const mat = led.material as THREE.MeshStandardMaterial;
        mat.color.set(ledHex);
        mat.emissive.set(ledHex);
        const speed = this.isTraining ? 7.0 : 2.2;
        const wave = 0.65 + 0.85 * Math.max(0, Math.sin(this.elapsed * speed + rack.phaseOffset + idx * 0.8));
        mat.emissiveIntensity = wave;
      });
    }

    this.renderer.render(this.scene, this.camera);

    const glAny = this.renderer.getContext() as { afterDraw?: (cb: () => void) => void } | null;
    if (this.isSoftwareGl && glAny && typeof glAny.afterDraw === 'function') {
      glAny.afterDraw(() => {
        if (this.running && !this.disposed) {
          this.rafId = requestAnimationFrame(this.animateLoop);
        }
      });
    } else {
      this.rafId = requestAnimationFrame(this.animateLoop);
    }
  };

  public dispose(): void {
    this.disposed = true;
    this.stopLoop();
    this.resizeObserver?.disconnect();
    if (this.renderer) {
      const dom = this.renderer.domElement;
      dom.removeEventListener('pointerdown', this.boundPointerDown);
      dom.removeEventListener('pointerup', this.boundPointerUp);
      dom.removeEventListener('pointermove', this.boundPointerMove);
      dom.removeEventListener('webglcontextlost', this.boundContextLost);
      dom.removeEventListener('webglcontextrestored', this.boundContextRestored);
    }
    this.controls?.dispose();
    this.envRT?.dispose();
    this.pmremGenerator?.dispose();
    this.shadowTex.dispose();
    disposeObjectTree(this.scene);
    this.renderer?.dispose();
    this.renderer = null;
  }
}

let activeInstance: OfficeScene3D | null = null;
let lastPayload: OfficeSyncPayload | null = null;

export const Office3DBridge = {
  sync(payload: OfficeSyncPayload): void {
    lastPayload = payload;
    const container = document.getElementById('office-3d-viewport');
    if (!container) return;
    if (!activeInstance) {
      activeInstance = new OfficeScene3D(container);
    }
    activeInstance.sync(payload);
  },
  setCameraPreset(preset: CameraPresetId): void {
    activeInstance?.setCameraPreset(preset);
  },
  focusPerson(uid: string): void {
    activeInstance?.focusPerson(uid);
  },
  dispose(): void {
    activeInstance?.dispose();
    activeInstance = null;
  },
  getLastPayload(): OfficeSyncPayload | null {
    return lastPayload;
  }
};

declare global {
  interface Window {
    OfficeScene3D?: typeof Office3DBridge;
  }
}

window.OfficeScene3D = Office3DBridge;
window.dispatchEvent(new CustomEvent('office3d-ready'));
