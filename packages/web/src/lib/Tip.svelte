<script lang="ts">
  import { onDestroy } from 'svelte';

  /** Short delay before show — native title attrs feel sluggish (~1s). */
  export let text: string;
  export let delayMs = 120;
  /** Prefer right of the control so left-rail tips aren't clipped. */
  export let placement: 'right' | 'top' = 'right';

  let anchor: HTMLElement;
  let visible = false;
  let tipEl: HTMLDivElement | undefined;
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let coords = { top: 0, left: 0 };

  function clearTimer() {
    if (showTimer !== undefined) {
      clearTimeout(showTimer);
      showTimer = undefined;
    }
  }

  function ensureTipMounted() {
    if (!tipEl) return;
    if (tipEl.parentElement !== document.body) {
      document.body.appendChild(tipEl);
    }
  }

  function position() {
    if (!anchor || !tipEl) return;
    ensureTipMounted();
    const r = anchor.getBoundingClientRect();
    const tip = tipEl.getBoundingClientRect();
    const pad = 8;
    let top: number;
    let left: number;

    if (placement === 'right') {
      left = r.right + pad;
      top = r.top + r.height / 2 - tip.height / 2;
    } else {
      left = r.left + r.width / 2 - tip.width / 2;
      top = r.top - tip.height - pad;
    }

    left = Math.max(pad, Math.min(left, window.innerWidth - tip.width - pad));
    top = Math.max(pad, Math.min(top, window.innerHeight - tip.height - pad));
    coords = { top, left };
  }

  function show() {
    clearTimer();
    showTimer = setTimeout(() => {
      visible = true;
      requestAnimationFrame(() => {
        position();
        requestAnimationFrame(position);
      });
    }, delayMs);
  }

  function hide() {
    clearTimer();
    visible = false;
  }

  onDestroy(() => {
    clearTimer();
    tipEl?.remove();
  });
</script>

<div
  class="tip-anchor"
  bind:this={anchor}
  role="presentation"
  onmouseenter={show}
  onmouseleave={hide}
  onfocusin={show}
  onfocusout={hide}
>
  <slot />
</div>

{#if visible}
  <div
    class="tip-bubble"
    role="tooltip"
    bind:this={tipEl}
    style:top="{coords.top}px"
    style:left="{coords.left}px"
  >
    {text}
  </div>
{/if}

<style>
  .tip-anchor {
    display: block;
    width: 100%;
  }

  .tip-anchor :global(button) {
    width: 100%;
  }

  .tip-bubble {
    position: fixed;
    z-index: 10000;
    max-width: min(280px, calc(100vw - 16px));
    padding: 0.55rem 0.7rem;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: #1a2a22;
    color: var(--ink);
    font-family: var(--font-body);
    font-size: 0.78rem;
    font-weight: 400;
    line-height: 1.4;
    letter-spacing: 0;
    text-transform: none;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    pointer-events: none;
  }
</style>
