<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import type { SimulationFrame } from '@vc/engine';
  import * as THREE from 'three';

  export let frames: SimulationFrame[] | null = null;
  export let playing = true;

  let canvas: HTMLCanvasElement;
  let renderer: THREE.WebGLRenderer;
  let scene: THREE.Scene;
  let camera: THREE.PerspectiveCamera;
  let partMeshes = new Map<string, THREE.Mesh>();
  let frameIndex = 0;
  let raf = 0;
  let disposed = false;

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
    // Rectilinear prism — full width/height/depth (Sims-style blocks)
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

  function applyFrame(frame: SimulationFrame) {
    for (const p of frame.parts) {
      const dims = p.dimensions ?? ([0.2, 0.2, 0.2] as [number, number, number]);
      const shape = p.shape ?? 'box';
      const mesh = ensureMesh(p.id, shape, dims);
      mesh.position.set(...p.position);
      mesh.quaternion.set(p.rotation[0], p.rotation[1], p.rotation[2], p.rotation[3]);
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

  function tick() {
    if (disposed) return;
    if (playing && frames && frames.length > 0) {
      applyFrame(frames[frameIndex]!);
      frameIndex = (frameIndex + 1) % frames.length;
    }
    renderer.render(scene, camera);
    raf = requestAnimationFrame(tick);
  }

  onMount(() => {
    scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x0c1210, 8, 28);
    camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.set(3.2, 2.4, 4.5);
    camera.lookAt(0, 0.8, 0);

    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;

    const hemi = new THREE.HemisphereLight(0xb8ffe0, 0x1a2a20, 0.85);
    scene.add(hemi);
    const dir = new THREE.DirectionalLight(0xfff2d6, 0.9);
    dir.position.set(4, 8, 2);
    dir.castShadow = true;
    scene.add(dir);

    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(12, 48),
      new THREE.MeshStandardMaterial({ color: 0x1a2a22, roughness: 0.95 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    const grid = new THREE.GridHelper(16, 32, 0x2f4a3a, 0x1e3328);
    grid.position.y = 0.01;
    scene.add(grid);

    const ro = new ResizeObserver(() => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      renderer.setSize(w, h, false);
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
    });
    ro.observe(canvas);

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      clearMeshes();
      renderer.dispose();
    };
  });

  $: if (frames) {
    frameIndex = 0;
    clearMeshes();
  }

  onDestroy(() => {
    disposed = true;
    cancelAnimationFrame(raf);
  });
</script>

<canvas bind:this={canvas} class="viewport"></canvas>

<style>
  .viewport {
    width: 100%;
    height: 100%;
    display: block;
    border-radius: 12px;
    background: radial-gradient(ellipse at 50% 20%, #1a2e24, #0a100e);
  }
</style>
