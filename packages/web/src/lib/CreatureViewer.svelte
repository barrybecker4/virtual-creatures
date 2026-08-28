<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import type { SimulationFrame } from '@vc/engine';
  import {
    CLIMB_PLATFORM_DEPTH,
    CLIMB_STAIRS_START_X,
    CLIMB_STEP_COUNT,
    CLIMB_STEP_RISE,
    CLIMB_STEP_RUN,
    CLIMB_STEP_WIDTH,
    CLIMB_SUMMIT_Y,
    CLIMB_TARGET,
  } from '@vc/engine';
  import * as THREE from 'three';
  import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

  interface Props {
    frames?: SimulationFrame[] | null;
    playing?: boolean;
    taskId?: string | null;
  }

  let { frames = null, playing = true, taskId = null }: Props = $props();

  let canvas: HTMLCanvasElement;
  let renderer: THREE.WebGLRenderer;
  let scene: THREE.Scene;
  let camera: THREE.PerspectiveCamera;
  let controls: OrbitControls;
  let partMeshes = new Map<string, THREE.Mesh>();
  let climbGroup: THREE.Group | null = null;
  let frameIndex = $state(0);
  let playbackTime = $state(0);
  let lastTick = 0;
  let raf = 0;
  let disposed = false;
  let sceneReady = $state(false);

  /** Keep the camera target on the creature as it moves. */
  let follow = $state(true);
  let userOrbiting = false;
  let orbitResumeTimer: ReturnType<typeof setTimeout> | null = null;

  const followTarget = new THREE.Vector3(0, 0.8, 0);
  const camOffset = new THREE.Vector3(3.2, 2.2, 4.5);
  const _centroid = new THREE.Vector3();

  function geometryForPart(
    shape: 'box' | 'capsule',
    dims: [number, number, number],
  ): THREE.BufferGeometry {
    const [w, h, d] = dims;
    if (shape === 'capsule') {
      const radius = Math.max(0.02, Math.max(w, d) * 0.5);
      const cylLen = Math.max(0.02, h - 2 * radius);
      return new THREE.CapsuleGeometry(radius, cylLen, 6, 12);
    }
    return new THREE.BoxGeometry(Math.max(0.02, w), Math.max(0.02, h), Math.max(0.02, d));
  }

  function ensureMesh(
    id: string,
    shape: 'box' | 'capsule',
    dims: [number, number, number],
  ): THREE.Mesh {
    let m = partMeshes.get(id);
    if (m) return m;
    const geo = geometryForPart(shape, dims);
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color().setHSL((partMeshes.size * 0.17) % 1, 0.5, 0.5),
      roughness: 0.5,
      metalness: 0.04,
    });
    m = new THREE.Mesh(geo, mat);
    m.castShadow = true;
    m.receiveShadow = true;
    scene.add(m);
    partMeshes.set(id, m);
    return m;
  }

  function centroidOf(frame: SimulationFrame): THREE.Vector3 {
    _centroid.set(0, 0, 0);
    if (frame.parts.length === 0) return _centroid;
    for (const p of frame.parts) {
      _centroid.x += p.position[0];
      _centroid.y += p.position[1];
      _centroid.z += p.position[2];
    }
    _centroid.multiplyScalar(1 / frame.parts.length);
    return _centroid;
  }

  function applyFrame(frame: SimulationFrame) {
    for (const p of frame.parts) {
      const dims = p.dimensions ?? ([0.2, 0.2, 0.2] as [number, number, number]);
      const shape = p.shape ?? 'box';
      const mesh = ensureMesh(p.id, shape, dims);
      mesh.position.set(...p.position);
      mesh.quaternion.set(p.rotation[0], p.rotation[1], p.rotation[2], p.rotation[3]);
    }

    const c = centroidOf(frame);
    followTarget.copy(c);

    if (follow && controls && !userOrbiting) {
      const prev = controls.target.clone();
      controls.target.lerp(c, 0.18);
      const delta = controls.target.clone().sub(prev);
      camera.position.add(delta);
      controls.update();
    }
  }

  function clearMeshes() {
    for (const m of partMeshes.values()) {
      scene?.remove(m);
      m.geometry.dispose();
      if (Array.isArray(m.material)) m.material.forEach((x) => x.dispose());
      else m.material.dispose();
    }
    partMeshes.clear();
  }

  function clearClimbGeometry() {
    if (!climbGroup || !scene) return;
    scene.remove(climbGroup);
    climbGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((x) => x.dispose());
        else obj.material.dispose();
      }
    });
    climbGroup = null;
  }

  function buildClimbGeometry() {
    if (!scene) return;
    clearClimbGeometry();
    const group = new THREE.Group();
    const stepMat = new THREE.MeshStandardMaterial({
      color: 0x4a6358,
      roughness: 0.85,
      metalness: 0.05,
    });
    for (let i = 0; i < CLIMB_STEP_COUNT; i++) {
      const rise = (i + 1) * CLIMB_STEP_RISE;
      const cx = CLIMB_STAIRS_START_X + i * CLIMB_STEP_RUN + CLIMB_STEP_RUN * 0.5;
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(CLIMB_STEP_RUN, rise, CLIMB_STEP_WIDTH),
        stepMat.clone(),
      );
      mesh.position.set(cx, rise * 0.5, 0);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    const stairsEndX = CLIMB_STAIRS_START_X + CLIMB_STEP_COUNT * CLIMB_STEP_RUN;
    const plat = new THREE.Mesh(
      new THREE.BoxGeometry(CLIMB_PLATFORM_DEPTH, CLIMB_SUMMIT_Y, CLIMB_STEP_WIDTH),
      stepMat.clone(),
    );
    plat.position.set(stairsEndX + CLIMB_PLATFORM_DEPTH * 0.5, CLIMB_SUMMIT_Y * 0.5, 0);
    plat.castShadow = true;
    plat.receiveShadow = true;
    group.add(plat);

    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(0.12, 16, 12),
      new THREE.MeshStandardMaterial({
        color: 0xffe066,
        emissive: 0xffaa00,
        emissiveIntensity: 0.85,
        roughness: 0.35,
      }),
    );
    marker.position.set(CLIMB_TARGET[0], CLIMB_TARGET[1], CLIMB_TARGET[2]);
    group.add(marker);

    scene.add(group);
    climbGroup = group;
  }

  function resetView() {
    if (!controls || !camera) return;
    camera.position.copy(followTarget).add(camOffset);
    controls.target.copy(followTarget);
    controls.update();
  }

  function tick(now: number) {
    if (disposed) return;
    try {
      const dt = lastTick ? Math.min(0.05, (now - lastTick) / 1000) : 0;
      lastTick = now;

      if (playing && frames && frames.length > 0) {
        const duration = frames[frames.length - 1]!.t;
        playbackTime += dt;
        const loopPad = 0.35;
        const cycle = duration + loopPad;
        const t = cycle > 0 ? playbackTime % cycle : 0;
        if (t <= duration) {
          while (frameIndex < frames.length - 1 && frames[frameIndex + 1]!.t <= t) {
            frameIndex += 1;
          }
          while (frameIndex > 0 && frames[frameIndex]!.t > t) {
            frameIndex -= 1;
          }
          applyFrame(frames[frameIndex]!);
        }
      } else if (controls) {
        controls.update();
      }
      renderer?.render(scene, camera);
    } catch (err) {
      console.error('CreatureViewer tick failed', err);
    }
    raf = requestAnimationFrame(tick);
  }

  onMount(() => {
    scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x0c1210, 18, 55);
    camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200);
    camera.position.copy(camOffset);

    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;

    controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = true;
    controls.enableZoom = true;
    controls.enableRotate = true;
    controls.screenSpacePanning = true;
    controls.minDistance = 1.2;
    controls.maxDistance = 40;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.target.set(0, 0.8, 0);
    controls.update();

    // While the user is dragging, pause auto-follow so orbit/pan feel natural
    controls.addEventListener('start', () => {
      userOrbiting = true;
      if (orbitResumeTimer) clearTimeout(orbitResumeTimer);
    });
    controls.addEventListener('end', () => {
      if (orbitResumeTimer) clearTimeout(orbitResumeTimer);
      orbitResumeTimer = setTimeout(() => {
        userOrbiting = false;
      }, 400);
    });

    const hemi = new THREE.HemisphereLight(0xb8ffe0, 0x1a2a20, 0.85);
    scene.add(hemi);
    const dir = new THREE.DirectionalLight(0xfff2d6, 0.9);
    dir.position.set(6, 12, 4);
    dir.castShadow = true;
    scene.add(dir);

    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(80, 64),
      new THREE.MeshStandardMaterial({ color: 0x1a2a22, roughness: 0.95 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    const grid = new THREE.GridHelper(80, 80, 0x3a5c4a, 0x1e3328);
    grid.position.y = 0.01;
    scene.add(grid);

    const ro = new ResizeObserver(() => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      renderer.setSize(w, h, false);
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
    });
    ro.observe(canvas.parentElement ?? canvas);

    sceneReady = true;
    tick(performance.now());

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      if (orbitResumeTimer) clearTimeout(orbitResumeTimer);
      ro.disconnect();
      controls.dispose();
      clearMeshes();
      clearClimbGeometry();
      renderer.dispose();
    };
  });

  $effect(() => {
    const id = taskId;
    if (!sceneReady) return;
    if (id === 'climb') buildClimbGeometry();
    else clearClimbGeometry();
  });

  let appliedFrames: SimulationFrame[] | null = null;

  // Only reset when the frames *reference* changes — parent store updates
  // (e.g. status after "Favorite") must not wipe the scene mid-playback.
  $effect(() => {
    const next = frames;
    if (next === appliedFrames) return;
    appliedFrames = next;
    frameIndex = 0;
    playbackTime = 0;
    lastTick = 0;
    if (next) clearMeshes();
  });

  onDestroy(() => {
    disposed = true;
    cancelAnimationFrame(raf);
  });
</script>

<div class="viewer">
  <canvas bind:this={canvas} class="viewport"></canvas>
  <div class="hud">
    <p class="hint">Drag rotate · Right-drag pan · Scroll zoom · Playback is real-time</p>
    <div class="btns">
      <button
        type="button"
        class:on={follow}
        onclick={() => (follow = !follow)}
        title="Keep camera centered on the creature"
      >
        {follow ? 'Following' : 'Follow off'}
      </button>
      <button type="button" onclick={resetView}>Reset view</button>
    </div>
  </div>
</div>

<style>
  .viewer {
    position: relative;
    width: 100%;
    height: 100%;
    border-radius: 12px;
    overflow: hidden;
  }
  .viewport {
    width: 100%;
    height: 100%;
    display: block;
    touch-action: none;
    background: radial-gradient(ellipse at 50% 20%, #1a2e24, #0a100e);
  }
  .hud {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.45rem 0.65rem;
    background: linear-gradient(transparent, rgba(8, 14, 11, 0.75));
    pointer-events: none;
  }
  .hint {
    margin: 0;
    font-size: 0.72rem;
    color: var(--muted);
  }
  .btns {
    display: flex;
    gap: 0.35rem;
    pointer-events: auto;
  }
  .btns button {
    font-size: 0.72rem;
    padding: 0.3rem 0.55rem;
  }
  .btns button.on {
    border-color: var(--accent);
    color: var(--accent);
  }
</style>
