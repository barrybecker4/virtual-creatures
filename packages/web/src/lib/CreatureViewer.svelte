<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import type { Genotype, SimulationFrame } from '@vc/engine';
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
  import { createShapes, createSkinned, fits, type CreatureMesh } from '$lib/creatureMesh';
  import { skinFor } from '$lib/skins';
  import { createStage, type Stage } from '$lib/stage';
  import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

  interface Props {
    frames?: SimulationFrame[] | null;
    /** Whose frames they are; without it only the physics shapes can be shown. */
    genotype?: Genotype | null;
    playing?: boolean;
    taskId?: string | null;
  }

  let { frames = null, genotype = null, playing = true, taskId = null }: Props = $props();

  let canvas: HTMLCanvasElement;
  let renderer: THREE.WebGLRenderer;
  let scene: THREE.Scene;
  let camera: THREE.PerspectiveCamera;
  let controls: OrbitControls;
  let stage: Stage;
  let creature: CreatureMesh | null = null;
  /** Counts creatures shown, so a skin that arrives late is not put on the wrong one. */
  let showing = 0;
  let owner: Genotype | null = null;
  let shapesTimer: ReturnType<typeof setTimeout> | null = null;
  /** The camera distance is ours to choose until the user zooms. */
  let userZoomed = false;
  let climbGroup: THREE.Group | null = null;
  let frameIndex = $state(0);
  let playbackTime = $state(0);
  let lastTick = 0;
  let raf = 0;
  let disposed = false;
  let sceneReady = $state(false);

  const SKIN_KEY = 'vc-show-skin';
  let showSkin = $state(typeof localStorage === 'undefined' || localStorage.getItem(SKIN_KEY) !== 'no');
  let skinFailed = $state(false);
  /** CPPN bodies are heaps of blocks, which a skin neither suits nor covers quickly. */
  const canSkin = $derived(!!genotype && genotype.encoding !== 'cppn');

  /** Keep the camera target on the creature as it moves. */
  let follow = $state(true);
  let userOrbiting = false;
  let orbitResumeTimer: ReturnType<typeof setTimeout> | null = null;

  const followTarget = new THREE.Vector3(0, 0.8, 0);
  const camOffset = new THREE.Vector3(3.2, 2.2, 4.5);
  const _centroid = new THREE.Vector3();

  function wear(mesh: CreatureMesh) {
    takeOff();
    creature = mesh;
    scene.add(mesh.object);
    if (frames?.[frameIndex]) pose(frameIndex, 0);
  }

  function takeOff() {
    if (shapesTimer) clearTimeout(shapesTimer);
    shapesTimer = null;
    if (!creature) return;
    scene?.remove(creature.object);
    creature.dispose();
    creature = null;
  }

  /** Dress the creature in its skin, or in plain shapes if that is chosen or the skin fails. */
  async function dress() {
    const turn = ++showing;
    const first = frames?.[0];
    takeOff();
    skinFailed = false;
    if (!first || !scene) return;
    if (!showSkin || !owner || owner.encoding === 'cppn') return wear(createShapes(first));
    // Usually ready at once; show something if the machine is busy
    shapesTimer = setTimeout(() => wear(createShapes(first)), 1500);
    try {
      const { skin, look } = await skinFor(owner);
      if (turn !== showing || disposed) return;
      if (!fits(skin, first)) throw new Error('The skin does not fit this body');
      wear(createSkinned(skin, look));
    } catch (err) {
      if (turn !== showing || disposed) return;
      console.error('Could not build a skin', err);
      skinFailed = true;
      wear(createShapes(first));
    }
  }

  function toggleSkin() {
    showSkin = !showSkin;
    localStorage.setItem(SKIN_KEY, showSkin ? 'yes' : 'no');
    void dress();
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

  /** Show frame `i`, moved on by `t` of the way to the next so that playback is smooth. */
  function pose(i: number, t: number) {
    const frame = frames![i]!;
    creature?.pose(frame, frames![i + 1], t);

    const c = centroidOf(frame);
    if (t > 0 && frames![i + 1]) {
      const now = c.clone();
      c.copy(now.lerp(centroidOf(frames![i + 1]!), t));
    }
    followTarget.copy(c);

    if (follow && controls && !userOrbiting) {
      const prev = controls.target.clone();
      controls.target.lerp(c, 0.18);
      const delta = controls.target.clone().sub(prev);
      camera.position.add(delta);
      controls.update();
    }
  }

  /** Stand just far enough back to see the whole creature. */
  function frameCreature() {
    const first = frames?.[0];
    if (!first || !controls) return;
    const c = centroidOf(first).clone();
    let reach = 0;
    for (const p of first.parts) {
      reach = Math.max(reach, c.distanceTo(_centroid.set(...p.position)) + Math.max(...p.dimensions) / 2);
    }
    const away = camera.position.clone().sub(controls.target).normalize();
    const distance = Math.max(1.3, (reach * 1.25) / Math.sin((camera.fov * Math.PI) / 360));
    controls.target.copy(c);
    camera.position.copy(c).addScaledVector(away, distance);
    controls.update();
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
      color: 0x3d5557,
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
    userZoomed = false;
    frameCreature();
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
          const from = frames[frameIndex]!.t;
          const gap = (frames[frameIndex + 1]?.t ?? from) - from;
          pose(frameIndex, gap > 0 ? Math.min(1, Math.max(0, (t - from) / gap)) : 0);
        }
      } else if (controls) {
        controls.update();
      }
      stage?.follow(followTarget, now / 1000);
      renderer?.render(scene, camera);
    } catch (err) {
      console.error('CreatureViewer tick failed', err);
    }
    raf = requestAnimationFrame(tick);
  }

  onMount(() => {
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(40, 1, 0.05, 200);
    camera.position.copy(camOffset);

    renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    stage = createStage(scene, renderer);

    controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = true;
    controls.enableZoom = true;
    controls.enableRotate = true;
    controls.screenSpacePanning = true;
    controls.minDistance = 0.5;
    controls.maxDistance = 40;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.target.set(0, 0.8, 0);
    controls.update();

    // While the user is dragging, pause auto-follow so orbit/pan feel natural
    canvas.addEventListener('wheel', () => (userZoomed = true), { passive: true });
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
      takeOff();
      clearClimbGeometry();
      stage.dispose();
      renderer.dispose();
    };
  });

  $effect(() => {
    const id = taskId;
    if (!sceneReady) return;
    stage.setTask(id);
    if (id === 'climb') buildClimbGeometry();
    else clearClimbGeometry();
  });

  let appliedFrames: SimulationFrame[] | null = null;

  // Only reset when the frames *reference* changes — parent store updates
  // (e.g. status after "Favorite") must not wipe the scene mid-playback.
  $effect(() => {
    const next = frames;
    if (!sceneReady || next === appliedFrames) return;
    appliedFrames = next;
    frameIndex = 0;
    playbackTime = 0;
    lastTick = 0;
    untrack(() => {
      owner = genotype;
      if (!userZoomed) frameCreature();
      void dress();
    });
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
      {#if canSkin}
        <button
          type="button"
          class:on={showSkin}
          onclick={toggleSkin}
          title={showSkin ? 'Show the simple shapes the physics uses' : 'Show the creature with its skin'}
        >
          {skinFailed ? 'Skin failed' : showSkin ? 'Skin' : 'Shapes'}
        </button>
      {/if}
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
    background: #0b1517;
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
