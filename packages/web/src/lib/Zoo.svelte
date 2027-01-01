<script lang="ts">
  import { onMount } from 'svelte';
  import { nicheKey, nicheLabel, type ArchiveCellSnapshot, type ArchiveSnapshot } from '@vc/engine';
  import {
    CLIMB_PLATFORM_DEPTH,
    CLIMB_STAIRS_START_X,
    CLIMB_STEP_COUNT,
    CLIMB_STEP_RISE,
    CLIMB_STEP_RUN,
    CLIMB_STEP_WIDTH,
    CLIMB_SUMMIT_Y,
  } from '@vc/engine';
  import * as THREE from 'three';
  import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
  import { createShapes, createSkinned, fits, type CreatureMesh } from '$lib/creatureMesh';
  import { skinFor } from '$lib/skins';
  import { createStage, type Stage } from '$lib/stage';
  import { assignPlaces, createReplayer, ZOO_LIMIT, type Recording } from '$lib/zooCast';

  interface Props {
    archive: ArchiveSnapshot | null;
    taskId: string;
    /** Open a creature on its own. */
    onSelect?: (cell: ArchiveCellSnapshot) => void;
  }
  let { archive, taskId, onSelect = () => {} }: Props = $props();

  const COLUMNS = 4;
  const RACERS = 8;
  const PLINTH = 0.05;

  interface Resident {
    cell: ArchiveCellSnapshot;
    recording: Recording;
    mesh: CreatureMesh;
    holder: THREE.Group;
    plot: THREE.Object3D;
  }

  let canvas: HTMLCanvasElement;
  let labels = $state<Array<{ key: string; name: string; score: string; best: boolean; x: number; y: number; show: boolean }>>([]);
  let race = $state(false);
  let ready = $state(false);
  let loading = $state(0);
  const canRace = $derived(taskId === 'walk' || taskId === 'swim');
  const hidden = $derived(Math.max(0, (archive?.cells.length ?? 0) - ZOO_LIMIT));

  let renderer: THREE.WebGLRenderer;
  let scene: THREE.Scene;
  let camera: THREE.PerspectiveCamera;
  let controls: OrbitControls;
  let stage: Stage;
  let places: Array<string | null> = [];
  const residents = new Map<string, Resident>();
  const replayer = createReplayer();
  /** Creatures that could not be shown, so as not to try them over and over. */
  const failed = new Set<string>();
  let wanted = new Map<string, ArchiveCellSnapshot>();
  let filling = false;
  let disposed = false;
  let onScreen = true;
  let clock = 0;
  let raceStart = 0;
  let userMoved = false;
  let shownTask = '';

  const plotGeometry = new THREE.CylinderGeometry(1, 1.04, PLINTH, 48).translate(0, -PLINTH / 2, 0);
  const plotMaterials = new Set<THREE.Material>();

  /** A round patch of ground that slides by underneath a walker, which itself stays in place. */
  function createPlot(radius: number): THREE.Mesh {
    const travel = { value: new THREE.Vector2() };
    const material = new THREE.MeshStandardMaterial({ color: 0x3a4a48, roughness: 1 });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uTravel = travel;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vGround; varying float vTop;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvec4 centre = modelMatrix * vec4(0., 0., 0., 1.); vGround = (modelMatrix * vec4(position, 1.)).xz - centre.xz; vTop = normal.y;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vGround; varying float vTop; uniform vec2 uTravel;')
        .replace(
          '#include <color_fragment>',
          /* glsl */ `#include <color_fragment>
          vec2 at = (vGround + uTravel) * 2.;
          vec2 line = abs(fract(at - .5) - .5) / fwidth(at);
          diffuseColor.rgb *= 1. + .8 * vTop * (1. - min(min(line.x, line.y), 1.));`,
        );
    };
    material.customProgramCacheKey = () => 'zoo-plot';
    plotMaterials.add(material);
    const plot = new THREE.Mesh(plotGeometry, material);
    plot.scale.set(radius, 1, radius);
    plot.receiveShadow = true;
    plot.userData.travel = travel;
    return plot;
  }

  const stairMaterial = new THREE.MeshStandardMaterial({ color: 0x3d5557, roughness: 0.85 });
  const stairBox = new THREE.BoxGeometry(1, 1, 1);
  const STAIR_GAP = 1.55;
  /** Only this wide a strip of the stairs is drawn, and it follows the climber sideways. */
  const STAIR_STRIP = 1.2;

  /** Only as many steps as the creature gets to, and a couple more, so they hide less. */
  function createStairs(furthest: number): THREE.Object3D {
    const needed = Math.ceil((furthest - CLIMB_STAIRS_START_X) / CLIMB_STEP_RUN) + 3;
    const count = Math.max(4, Math.min(CLIMB_STEP_COUNT, needed));
    const summit = count === CLIMB_STEP_COUNT;
    const steps = new THREE.InstancedMesh(stairBox, stairMaterial, count + (summit ? 1 : 0));
    const m = new THREE.Matrix4();
    for (let i = 0; i < count; i++) {
      const rise = (i + 1) * CLIMB_STEP_RISE;
      m.makeScale(CLIMB_STEP_RUN, rise, 1);
      m.setPosition(CLIMB_STAIRS_START_X + (i + 0.5) * CLIMB_STEP_RUN, rise / 2, 0);
      steps.setMatrixAt(i, m);
    }
    if (summit) {
      m.makeScale(CLIMB_PLATFORM_DEPTH, CLIMB_SUMMIT_Y, 1);
      m.setPosition(CLIMB_STAIRS_START_X + count * CLIMB_STEP_RUN + CLIMB_PLATFORM_DEPTH / 2, CLIMB_SUMMIT_Y / 2, 0);
      steps.setMatrixAt(count, m);
    }
    steps.castShadow = steps.receiveShadow = true;
    steps.computeBoundingSphere();
    return steps;
  }

  /** Where the creature in place `i` stands. */
  function spot(i: number): THREE.Vector3 {
    const column = i % COLUMNS;
    const row = Math.floor(i / COLUMNS);
    if (shownTask === 'climb') return new THREE.Vector3(((i % 8) - 3.5) * STAIR_GAP, 0, -Math.floor(i / 8) * 5);
    // Every other row is shifted, so that nobody stands right behind somebody else
    return new THREE.Vector3((column - (COLUMNS - 1) / 2) * 2.4 + (row % 2 ? 0.6 : -0.6), 0, -row * 2.9);
  }

  function remove(key: string) {
    const r = residents.get(key);
    if (!r) return;
    residents.delete(key);
    scene.remove(r.holder, r.plot);
    r.mesh.dispose();
    if (r.plot instanceof THREE.InstancedMesh) r.plot.dispose();
    else if (r.plot instanceof THREE.Mesh) {
      plotMaterials.delete(r.plot.material);
      r.plot.material.dispose();
    }
  }

  async function prepare(cell: ArchiveCellSnapshot, task: string): Promise<Resident> {
    const { genotype } = cell;
    const recording = await replayer.replay(genotype, task);
    const [first] = recording.moment(0);
    let mesh: CreatureMesh | null = null;
    if (genotype.encoding !== 'cppn') {
      try {
        const { skin, look } = await skinFor(genotype);
        if (fits(skin, first)) mesh = createSkinned(skin, look);
      } catch (err) {
        console.error('Could not build a skin', err);
      }
    }
    mesh ??= createShapes(first);
    const holder = new THREE.Group();
    holder.add(mesh.object);
    const plot =
      task === 'climb' ? createStairs(recording.furthest) : createPlot(Math.min(1.2, Math.max(0.55, recording.reach + 0.1)));
    plot.visible = task !== 'swim';
    return { cell, recording, mesh, holder, plot };
  }

  /** Bring the scene up to date with the archive, one creature at a time. */
  async function fill() {
    if (filling) return;
    filling = true;
    try {
      while (!disposed) {
        const due = [...wanted].filter(
          ([key, cell]) => residents.get(key)?.cell.genotype.id !== cell.genotype.id && !failed.has(cell.genotype.id),
        );
        loading = due.length;
        if (due.length === 0) break;
        // Empty places first, then the best
        due.sort(([a, x], [b, y]) => Number(residents.has(a)) - Number(residents.has(b)) || y.fitness - x.fitness);
        const [key, cell] = due[0]!;
        const task = shownTask;
        try {
          const made = await prepare(cell, task);
          if (disposed || task !== shownTask || !wanted.has(key)) {
            made.mesh.dispose();
            continue;
          }
          remove(key);
          residents.set(key, made);
          scene.add(made.holder, made.plot);
        } catch (err) {
          if (disposed) return;
          console.error('Could not show a creature', err);
          failed.add(cell.genotype.id);
        }
      }
    } finally {
      filling = false;
    }
  }

  /** A spare camera to try views with. */
  const trial = new THREE.PerspectiveCamera();

  /** The closest view from a given direction that takes in every point. */
  function viewOf(points: THREE.Vector3[], from: THREE.Vector3): { position: THREE.Vector3; target: THREE.Vector3 } {
    const target = points.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(points.length);
    trial.copy(camera);
    const p = new THREE.Vector3();
    // No closer than where everything is sure to be in front of the camera
    const spread = Math.max(...points.map((q) => q.distanceTo(target)));
    for (let distance = spread + 1.5; ; distance *= 1.05) {
      const centre = target.clone();
      let box = new THREE.Box2();
      // Settle the middle first, since nearer things take up more room
      for (let i = 0; i < 4; i++) {
        trial.position.copy(centre).addScaledVector(from, distance);
        trial.lookAt(centre);
        trial.updateMatrixWorld();
        box = new THREE.Box2();
        for (const q of points) box.expandByPoint(new THREE.Vector2(p.copy(q).project(trial).x, p.y));
        const half = distance * Math.tan((camera.fov * Math.PI) / 360);
        const middle = box.getCenter(new THREE.Vector2());
        if (i === 3) break;
        centre.x += middle.x * half * camera.aspect;
        centre.z -= (middle.y * half) / Math.max(0.3, from.y);
      }
      const fits = box.min.x > -0.94 && box.max.x < 0.94 && box.min.y > -0.8 && box.max.y < 0.9;
      if (fits || distance > 60) return { position: trial.position.clone(), target: centre };
    }
  }

  function frameAll() {
    if (!camera || userMoved || (race && canRace)) return;
    const points = places.flatMap((key, i) => {
      if (!key) return [];
      const at = spot(i);
      if (shownTask === 'climb') {
        return [-0.7, 0.7].flatMap((x) => [new THREE.Vector3(at.x + x, 0, 1.2 + at.z), new THREE.Vector3(at.x + x, 1, at.z - 2.5)]);
      }
      const low = shownTask === 'swim' ? 0.4 : 0;
      return [
        new THREE.Vector3(at.x - 0.9, low, at.z + 1),
        new THREE.Vector3(at.x + 0.9, low, at.z + 1),
        new THREE.Vector3(at.x, low + 1, at.z),
      ];
    });
    if (points.length === 0) return;
    const { position, target } = viewOf(points, new THREE.Vector3(0, shownTask === 'climb' ? 0.62 : 0.5, 0.87).normalize());
    controls.target.copy(target);
    camera.position.copy(position);
    controls.update();
  }

  const _v = new THREE.Vector3();

  function draw(seconds: number) {
    const racing = race && canRace;
    const order = [...residents].sort(([, a], [, b]) => b.cell.fitness - a.cell.fitness);
    const racers = new Map(order.slice(0, RACERS).map(([key], i) => [key, i]));
    let ahead = 0;
    const nextLabels: typeof labels = [];

    for (const [key, r] of residents) {
      const lane = racers.get(key);
      const show = !racing || lane !== undefined;
      r.holder.visible = show;
      r.plot.visible = !racing && shownTask !== 'swim';
      if (!show) continue;

      const length = r.recording.duration + 0.5;
      const t = Math.min(r.recording.duration, racing ? seconds - raceStart : seconds % length);
      const [now, next, blend] = r.recording.moment(t);
      r.mesh.pose(now, next, blend);
      const mid = r.recording.middle(t);

      if (racing) {
        // Turn every journey to run the same way, from one start line
        const start = r.recording.middle(0);
        r.holder.rotation.y = r.recording.heading;
        r.holder.position.set(-start[0], 0, -start[2]).applyAxisAngle(THREE.Object3D.DEFAULT_UP, r.recording.heading);
        r.holder.position.z -= (lane! - (racers.size - 1) / 2) * 1.5;
        ahead = Math.max(ahead, _v.set(...mid).applyAxisAngle(THREE.Object3D.DEFAULT_UP, r.recording.heading).x + r.holder.position.x);
      } else {
        const place = spot(places.indexOf(key));
        // Climbers go up and away from the viewer
        r.holder.rotation.y = r.plot.rotation.y = shownTask === 'climb' ? Math.PI / 2 : 0;
        if (shownTask === 'climb') {
          const side = r.recording.steady(t)[1];
          const edge = CLIMB_STEP_WIDTH / 2;
          const left = Math.max(-edge, side - STAIR_STRIP / 2);
          const right = Math.min(edge, side + STAIR_STRIP / 2);
          r.holder.position.set(place.x - side, 0, place.z);
          r.plot.visible = right > left;
          r.plot.scale.z = Math.max(0.01, right - left);
          r.plot.position.set(place.x + (left + right) / 2 - side, 0, place.z);
        } else {
          const [x, z] = r.recording.steady(t);
          const swim = shownTask === 'swim';
          r.holder.position.set(place.x - x, swim ? 0 : PLINTH, place.z - z);
          r.plot.position.set(place.x, PLINTH, place.z);
          (r.plot.userData.travel?.value as THREE.Vector2 | undefined)?.set(x, z);
        }
      }

      _v.set(...mid).applyAxisAngle(THREE.Object3D.DEFAULT_UP, r.holder.rotation.y).add(r.holder.position);
      if (!racing) {
        // Under the creature's own spot, so labels stay still
        const place = spot(places.indexOf(key));
        if (shownTask === 'climb') _v.set(place.x, 0, place.z + 1);
        else if (shownTask === 'swim') _v.set(place.x, r.recording.middle(0)[1] - 0.55, place.z);
        else _v.set(place.x, 0, place.z + Math.min(1.2, r.recording.reach));
      } else _v.y -= 0.35;
      _v.project(camera);
      nextLabels.push({
        key,
        name: nicheLabel(r.cell),
        score: r.cell.fitness.toFixed(1),
        best: key === order[0]![0],
        x: (_v.x * 0.5 + 0.5) * canvas.clientWidth,
        y: (-_v.y * 0.5 + 0.5) * canvas.clientHeight,
        show: _v.z < 1 && Math.abs(_v.x) < 1 && Math.abs(_v.y) < 1,
      });
    }
    labels = nextLabels;

    if (racing) {
      const longest = Math.max(1, ...order.slice(0, RACERS).map(([, r]) => r.recording.duration));
      if (seconds - raceStart > longest + 1.5) raceStart = seconds;
      if (!userMoved && racers.size > 0) {
        const side = ((racers.size - 1) / 2) * 1.5 + 0.7;
        const low = shownTask === 'swim' ? 0.5 : 0;
        const points = [-side, side].flatMap((z) => [new THREE.Vector3(-0.8, low, z), new THREE.Vector3(Math.max(4, ahead + 0.9), low + 0.7, z)]);
        const { position, target } = viewOf(points, new THREE.Vector3(0.25, 0.5, 0.83).normalize());
        controls.target.lerp(target, 0.06);
        camera.position.lerp(position, 0.06);
      }
    }
    controls.update();
    stage.follow(controls.target, seconds);
    renderer.render(scene, camera);
  }

  onMount(() => {
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(32, 1, 0.1, 200);
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    stage = createStage(scene, renderer, { wide: true });
    controls = new OrbitControls(camera, canvas);
    controls.maxPolarAngle = Math.PI * 0.48;
    controls.maxDistance = 45;
    controls.addEventListener('start', () => (userMoved = true));

    const resize = new ResizeObserver(() => {
      renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
      camera.aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
      camera.updateProjectionMatrix();
      frameAll();
    });
    resize.observe(canvas.parentElement!);
    const watch = new IntersectionObserver(([e]) => (onScreen = e!.isIntersecting));
    watch.observe(canvas);

    let raf = 0;
    let last = 0;
    const tick = (ms: number) => {
      raf = requestAnimationFrame(tick);
      // Time stands still while nobody can see it (browsers pause hidden tabs by themselves)
      const dt = last ? Math.min(0.05, (ms - last) / 1000) : 0;
      last = ms;
      if (!onScreen) return;
      clock += dt;
      draw(clock);
    };
    raf = requestAnimationFrame(tick);
    ready = true;

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      resize.disconnect();
      watch.disconnect();
      replayer.dispose();
      for (const key of [...residents.keys()]) remove(key);
      plotGeometry.dispose();
      stairBox.dispose();
      stairMaterial.dispose();
      controls.dispose();
      stage.dispose();
      renderer.dispose();
    };
  });

  $effect(() => {
    const next = archive;
    const task = taskId;
    if (!ready) return;
    if (task !== shownTask) {
      shownTask = task;
      for (const key of [...residents.keys()]) remove(key);
      places = [];
      userMoved = false;
      stage.setTask(task);
    }
    const before = places.filter((p) => p).length;
    places = assignPlaces(places, next);
    wanted = new Map((next?.cells ?? []).map((c) => [nicheKey(c), c] as const).filter(([key]) => places.includes(key)));
    for (const key of [...residents.keys()]) if (!wanted.has(key)) remove(key);
    for (const [key, r] of residents) {
      // Same creature, perhaps filed again with a new record
      const cell = wanted.get(key)!;
      if (cell.genotype.id === r.cell.genotype.id) r.cell = cell;
    }
    if (places.filter((p) => p).length !== before) frameAll();
    void fill();
  });

  function toggleRace() {
    race = !race;
    raceStart = clock;
    userMoved = false;
    if (!race) frameAll();
  }

  function resetView() {
    userMoved = false;
    frameAll();
  }

  function open(key: string) {
    const r = residents.get(key);
    if (r) onSelect(r.cell);
  }
</script>

<div class="zoo">
  <canvas bind:this={canvas}></canvas>
  {#each labels as l (l.key)}
    {#if l.show}
      <button type="button" class="tag" class:best={l.best} class:narrow={taskId === 'climb'} style:left="{l.x}px" style:top="{l.y}px" onclick={() => open(l.key)} title="Open this creature on its own">
        <b>{l.score}</b> {l.name}
      </button>
    {/if}
  {/each}
  {#if labels.length === 0}
    <p class="empty">{loading > 0 ? 'Bringing in the first creatures…' : 'The best creature of every kind will appear here as the run goes.'}</p>
  {/if}
  <div class="bar">
    <p>
      {labels.length > 0 ? 'The best of each kind of body. Click a label to open one.' : ''}
      {hidden > 0 ? `${hidden} weaker ${hidden === 1 ? 'kind is' : 'kinds are'} not shown.` : ''}
      {loading > 0 && labels.length > 0 ? `${loading} on the way…` : ''}
    </p>
    <div class="btns">
      {#if canRace}
        <button type="button" class:on={race} onclick={toggleRace} title="Start the best {RACERS} from one line and see how far each gets">Race</button>
      {/if}
      <button type="button" onclick={resetView}>Reset view</button>
    </div>
  </div>
</div>

<style>
  .zoo {
    position: relative;
    width: 100%;
    height: 100%;
    border-radius: 12px;
    overflow: hidden;
  }
  canvas {
    width: 100%;
    height: 100%;
    display: block;
    touch-action: none;
    background: #0b1517;
  }
  .tag {
    position: absolute;
    transform: translate(-50%, 0);
    padding: 0.12rem 0.45rem;
    font-size: 0.68rem;
    line-height: 1.3;
    white-space: nowrap;
    color: var(--ink);
    background: rgba(8, 14, 11, 0.62);
    border: 1px solid transparent;
    border-radius: 999px;
  }
  .tag.narrow {
    width: 4rem;
    font-size: 0.6rem;
    line-height: 1.15;
    white-space: normal;
    border-radius: 8px;
    padding: 0.12rem 0.2rem;
  }
  .tag:hover,
  .tag:focus-visible {
    border-color: var(--accent);
    z-index: 1;
  }
  .tag b {
    font-family: var(--font-mono);
    font-weight: 500;
    color: var(--accent);
  }
  .tag.best b {
    color: #e8c547;
  }
  .empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    margin: 0;
    color: var(--muted);
    font-size: 0.85rem;
    pointer-events: none;
  }
  .bar {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.45rem 0.65rem;
    background: linear-gradient(transparent, rgba(8, 14, 11, 0.75));
    pointer-events: none;
  }
  .bar p {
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
