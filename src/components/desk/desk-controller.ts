import deskScreensData from '../../data/desk-screens.json';
import {
  computeBestFitAffine,
  computeSliceCorners,
  createHomographySampler
} from './homography';
import { initLaptopPlayer } from './laptop-player';
import type {
  DeskScreensConfig,
  ScreenCorners,
  ScreenKey,
  TimeOfDay
} from './types';

type PanZone = 'left' | 'center' | 'right';

const SCREENS_CONFIG = deskScreensData as DeskScreensConfig;
const HOME_VIEW_STORAGE_KEY = 'eebo:home-view';

// Minimum scene scale keeps the center monitor legible on smaller/split viewports.
const MIN_SCENE_SCALE = 0.66;
// Source 1920x1080 coordinates framing left monitor, center monitor, and MacBook with breathing room.
const PAD_LEFT_X = 240;
const PAD_RIGHT_X = 1680;
const CENTER_FOCUS_X = 965;
const PAN_ACTIVATION_THRESHOLD = 24;

const LEFT_ROW_SLICES: ReadonlyArray<[number, number]> = [
  [0.0, 0.175],
  [0.175, 0.24],
  [0.24, 0.36],
  [0.36, 0.48],
  [0.48, 0.604],
  [0.604, 0.669],
  [0.669, 0.808],
  [0.808, 1.0]
];

let activeCleanup: (() => void) | null = null;

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function isTimeOfDay(val: string | null | undefined): val is TimeOfDay {
  return (
    val === 'morning' || val === 'day' || val === 'sunset' || val === 'night'
  );
}

function isPanZone(val: string | null | undefined): val is PanZone {
  return val === 'left' || val === 'center' || val === 'right';
}

function resolveAutoTimeOfDay(timezone = 'America/Los_Angeles'): TimeOfDay {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour: 'numeric',
      minute: '2-digit',
      hour12: false
    }).formatToParts(new Date());

    let hour = 12;
    let minute = 0;
    for (const part of parts) {
      if (part.type === 'hour') hour = parseInt(part.value, 10);
      else if (part.type === 'minute') minute = parseInt(part.value, 10);
    }
    if (hour === 24) hour = 0;

    const totalMinutes = hour * 60 + minute;
    if (totalMinutes >= 300 && totalMinutes < 600) return 'morning';
    if (totalMinutes >= 600 && totalMinutes < 1020) return 'day';
    if (totalMinutes >= 1020 && totalMinutes < 1230) return 'sunset';
    return 'night';
  } catch {
    return 'day';
  }
}

export function cleanupDeskHero(): void {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
}

export function initDeskHero(): void {
  cleanupDeskHero();

  const homePage = document.querySelector<HTMLElement>('.desk-home-page');
  const viewButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-home-view-set]')
  );
  const stage = document.querySelector<HTMLElement>('[data-desk-stage]');

  // Restore saved view preference immediately (handles Astro ClientRouter returns cleanly).
  if (homePage) {
    let initialView: 'desk' | 'simple' = 'desk';
    try {
      if (sessionStorage.getItem(HOME_VIEW_STORAGE_KEY) === 'simple') {
        initialView = 'simple';
      }
    } catch {}
    homePage.setAttribute('data-home-view', initialView);
  }

  let disposed = false;
  let applyScreenLayoutsRef: (() => void) | null = null;
  let resetPanToCenterRef: (() => void) | null = null;

  const viewHandlers: Array<() => void> = [];
  for (const btn of viewButtons) {
    const handler = () => {
      const next = btn.dataset.homeViewSet === 'simple' ? 'simple' : 'desk';
      try {
        sessionStorage.setItem(HOME_VIEW_STORAGE_KEY, next);
      } catch {}
      if (homePage) {
        homePage.setAttribute('data-home-view', next);
      }
      if (next === 'desk') {
        resetPanToCenterRef?.();
        window.requestAnimationFrame(() => {
          if (!disposed) applyScreenLayoutsRef?.();
        });
      }
    };
    btn.addEventListener('click', handler);
    viewHandlers.push(() => btn.removeEventListener('click', handler));
  }

  if (!stage) {
    activeCleanup = () => {
      disposed = true;
      viewHandlers.forEach((fn) => fn());
    };
    return;
  }

  const canvas = stage.querySelector<HTMLElement>('[data-desk-canvas]');
  const bgPrimary = stage.querySelector<HTMLImageElement>(
    '[data-desk-bg-primary]'
  );
  const bgSecondary = stage.querySelector<HTMLImageElement>(
    '[data-desk-bg-secondary]'
  );
  const screenSlots = Array.from(
    stage.querySelectorAll<HTMLElement>('.desk-screen-slot')
  );
  const panBtns = Array.from(
    stage.querySelectorAll<HTMLButtonElement>('[data-pan-target]')
  );
  const clockRoot = stage.querySelector<HTMLElement>('[data-desk-clock]');
  const todBadge = stage.querySelector<HTMLElement>('[data-desk-tod-badge]');
  const playerRoot = stage.querySelector<HTMLElement>('[data-desk-player]');

  if (!canvas || !bgPrimary || !bgSecondary || screenSlots.length === 0) {
    activeCleanup = () => {
      disposed = true;
      viewHandlers.forEach((fn) => fn());
    };
    return;
  }

  const timezone = clockRoot?.dataset.timezone || 'America/Los_Angeles';
  const reducedMotionQuery = window.matchMedia(
    '(prefers-reduced-motion: reduce)'
  );

  let currentTod: TimeOfDay = 'day';
  let fadeSeq = 0;
  let fadeTimer: number | null = null;
  let clockTimer: number | null = null;

  // Camera pan state
  let panZone: PanZone = 'center';
  let canPan = false;
  let centerOffsetX = 0;
  let leftOffsetX = 0;
  let rightOffsetX = 0;
  let hoverDwellTimer: number | null = null;
  let pendingHoverTarget: PanZone | null = null;
  let resizeRafOuter: number | null = null;
  let resizeRafInner: number | null = null;
  let lastWheelPanAt = 0;
  let touchStartX = 0;
  let touchStartY = 0;
  let touchTracking = false;

  const clearHoverDwell = () => {
    if (hoverDwellTimer !== null) {
      window.clearTimeout(hoverDwellTimer);
      hoverDwellTimer = null;
    }
    pendingHoverTarget = null;
  };

  const syncPanUI = () => {
    stage.setAttribute('data-pan-active', canPan ? 'true' : 'false');
    stage.setAttribute('data-pan-zone', panZone);
    for (const btn of panBtns) {
      const isCurrent = btn.dataset.panTarget === panZone;
      btn.classList.toggle('is-active', isCurrent);
      btn.setAttribute('aria-pressed', isCurrent ? 'true' : 'false');
    }
  };

  const applyPanTransform = () => {
    if (!canPan || panZone === 'center') {
      canvas.style.transform = '';
      return;
    }
    const targetOffsetX = panZone === 'left' ? leftOffsetX : rightOffsetX;
    const shiftX = Math.round(targetOffsetX - centerOffsetX);
    canvas.style.transform =
      shiftX === 0 ? '' : `translate3d(${shiftX}px, 0, 0)`;
  };

  const setPanZone = (nextZone: PanZone) => {
    if (!canPan && nextZone !== 'center') return;
    if (panZone === nextZone) return;
    panZone = nextZone;
    syncPanUI();
    applyPanTransform();
  };

  resetPanToCenterRef = () => {
    clearHoverDwell();
    panZone = 'center';
    syncPanUI();
    applyPanTransform();
  };

  const applyScreenLayouts = () => {
    const viewW = stage.clientWidth;
    const viewH = stage.clientHeight;
    if (viewW <= 0 || viewH <= 0) return;

    const coverScale = Math.max(
      viewW / SCREENS_CONFIG.width,
      viewH / SCREENS_CONFIG.height
    );
    const sceneScale = Math.max(coverScale, MIN_SCENE_SCALE);
    const sceneW = SCREENS_CONFIG.width * sceneScale;
    const sceneH = SCREENS_CONFIG.height * sceneScale;
    const minOffsetX = Math.min(0, viewW - sceneW);

    centerOffsetX = clamp(
      viewW / 2 - CENTER_FOCUS_X * sceneScale,
      minOffsetX,
      0
    );
    leftOffsetX = clamp(-PAD_LEFT_X * sceneScale, minOffsetX, 0);
    rightOffsetX = clamp(viewW - PAD_RIGHT_X * sceneScale, minOffsetX, 0);

    canPan =
      leftOffsetX - centerOffsetX >= PAN_ACTIVATION_THRESHOLD ||
      centerOffsetX - rightOffsetX >= PAN_ACTIVATION_THRESHOLD;

    if (!canPan) {
      clearHoverDwell();
      panZone = 'center';
    }

    const offsetY = (viewH - sceneH) * 0.46;

    if (resizeRafOuter !== null) {
      window.cancelAnimationFrame(resizeRafOuter);
      resizeRafOuter = null;
    }
    if (resizeRafInner !== null) {
      window.cancelAnimationFrame(resizeRafInner);
      resizeRafInner = null;
    }

    canvas.classList.add('is-resizing');
    canvas.style.width = `${sceneW.toFixed(2)}px`;
    canvas.style.height = `${sceneH.toFixed(2)}px`;
    canvas.style.left = `${centerOffsetX.toFixed(2)}px`;
    canvas.style.top = `${offsetY.toFixed(2)}px`;
    syncPanUI();
    applyPanTransform();

    resizeRafOuter = window.requestAnimationFrame(() => {
      resizeRafOuter = null;
      resizeRafInner = window.requestAnimationFrame(() => {
        resizeRafInner = null;
        if (!disposed) {
          canvas.classList.remove('is-resizing');
        }
      });
    });

    const pct = (val: number, min: number, span: number) =>
      `${(((val - min) / span) * 100).toFixed(3)}%`;

    for (const slot of screenSlots) {
      const key = slot.dataset.screen as ScreenKey | undefined;
      if (!key || !SCREENS_CONFIG.screens[key]) continue;
      const { tl, tr, br, bl } = SCREENS_CONFIG.screens[key].corners;

      const xs = [tl[0], tr[0], br[0], bl[0]];
      const ys = [tl[1], tr[1], br[1], bl[1]];
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      const boxW = Math.max(1, maxX - minX);
      const boxH = Math.max(1, maxY - minY);

      slot.style.left = `${(minX * sceneScale).toFixed(2)}px`;
      slot.style.top = `${(minY * sceneScale).toFixed(2)}px`;
      slot.style.width = `${(boxW * sceneScale).toFixed(2)}px`;
      slot.style.height = `${(boxH * sceneScale).toFixed(2)}px`;
      slot.style.transform = '';
      slot.style.clipPath = `polygon(${pct(tl[0], minX, boxW)} ${pct(tl[1], minY, boxH)}, ${pct(tr[0], minX, boxW)} ${pct(tr[1], minY, boxH)}, ${pct(br[0], minX, boxW)} ${pct(br[1], minY, boxH)}, ${pct(bl[0], minX, boxW)} ${pct(bl[1], minY, boxH)})`;

      const localCorners: ScreenCorners = {
        tl: [(tl[0] - minX) * sceneScale, (tl[1] - minY) * sceneScale],
        tr: [(tr[0] - minX) * sceneScale, (tr[1] - minY) * sceneScale],
        br: [(br[0] - minX) * sceneScale, (br[1] - minY) * sceneScale],
        bl: [(bl[0] - minX) * sceneScale, (bl[1] - minY) * sceneScale]
      };

      if (key === 'left') {
        const sample = createHomographySampler(localCorners);
        LEFT_ROW_SLICES.forEach(([v0, v1], idx) => {
          const row = slot.querySelector<HTMLElement>(
            `[data-affine-row="${idx}"]`
          );
          if (!row) return;
          const affine = computeBestFitAffine(
            computeSliceCorners(sample, v0, v1)
          );
          row.style.width = `${affine.width.toFixed(2)}px`;
          row.style.height = `${affine.height.toFixed(2)}px`;
          row.style.transform = affine.matrix;
        });
      } else if (key === 'laptop') {
        const plane = slot.querySelector<HTMLElement>(
          '[data-affine-plane="full"]'
        );
        if (plane) {
          const affine = computeBestFitAffine(localCorners);
          plane.style.width = `${affine.width.toFixed(2)}px`;
          plane.style.height = `${affine.height.toFixed(2)}px`;
          plane.style.transform = affine.matrix;
        }
      }
    }

    stage.setAttribute('data-screens-ready', 'true');
  };

  applyScreenLayoutsRef = applyScreenLayouts;

  const applyBackgroundForTod = (nextTod: TimeOfDay, immediate = false) => {
    currentTod = nextTod;
    stage.setAttribute('data-tod', nextTod);
    if (todBadge) {
      todBadge.textContent = nextTod.charAt(0).toUpperCase() + nextTod.slice(1);
    }

    const src1920 = `/assets/desk/1920/desk-${nextTod}.webp`;
    const srcsetVal = `/assets/desk/1920/desk-${nextTod}.webp 1920w, /assets/desk/2560/desk-${nextTod}.webp 2560w`;

    if (immediate) {
      bgPrimary.src = src1920;
      bgPrimary.srcset = srcsetVal;
      bgSecondary.classList.remove('is-visible');
      return;
    }

    const token = ++fadeSeq;
    if (fadeTimer !== null) {
      window.clearTimeout(fadeTimer);
      fadeTimer = null;
    }

    const loader = new Image();
    loader.srcset = srcsetVal;
    loader.sizes = '100vw';
    loader.src = src1920;

    const commitCrossfade = () => {
      if (disposed || token !== fadeSeq) return;
      bgSecondary.srcset = srcsetVal;
      bgSecondary.sizes = '100vw';
      bgSecondary.src = src1920;
      bgSecondary.classList.add('is-visible');

      fadeTimer = window.setTimeout(() => {
        if (disposed || token !== fadeSeq) return;
        bgPrimary.srcset = srcsetVal;
        bgPrimary.src = src1920;
        bgSecondary.classList.remove('is-visible');
        fadeTimer = null;
      }, 580);
    };

    if (typeof loader.decode === 'function') {
      loader.decode().then(commitCrossfade).catch(commitCrossfade);
    } else {
      loader.onload = commitCrossfade;
      loader.onerror = commitCrossfade;
    }
  };

  const tickClock = () => {
    if (disposed) return;

    if (clockRoot) {
      const now = new Date();
      const hourEl = clockRoot.querySelector<HTMLElement>('.desk-lcd-hour');
      const colonEl = clockRoot.querySelector<HTMLElement>('.desk-lcd-colon');
      const minEl = clockRoot.querySelector<HTMLElement>('.desk-lcd-minute');
      const secEl = clockRoot.querySelector<HTMLElement>('.desk-lcd-second');
      const periodEl = clockRoot.querySelector<HTMLElement>('.desk-lcd-period');
      const dateEl = clockRoot.querySelector<HTMLElement>(
        '[data-desk-clock-date]'
      );

      try {
        const parts = new Intl.DateTimeFormat('en-US', {
          timeZone: timezone,
          hour: 'numeric',
          minute: '2-digit',
          second: '2-digit',
          hour12: true
        }).formatToParts(now);

        let h = '';
        let m = '';
        let s = '';
        let p = '';
        for (const part of parts) {
          if (part.type === 'hour') h = part.value;
          else if (part.type === 'minute') m = part.value;
          else if (part.type === 'second') s = part.value;
          else if (part.type === 'dayPeriod') p = part.value;
        }

        if (hourEl && hourEl.textContent !== h) hourEl.textContent = h;
        if (minEl && minEl.textContent !== m) minEl.textContent = m;
        if (secEl && secEl.textContent !== s) secEl.textContent = s;
        if (periodEl && periodEl.textContent !== p) periodEl.textContent = p;
        if (colonEl) {
          colonEl.classList.toggle('is-dim', now.getSeconds() % 2 === 0);
        }

        if (dateEl) {
          const nextDate = new Intl.DateTimeFormat('en-US', {
            timeZone: timezone,
            weekday: 'short',
            month: 'short',
            day: 'numeric'
          }).format(now);
          if (dateEl.textContent !== nextDate) dateEl.textContent = nextDate;
        }
      } catch {}

      const autoTod = resolveAutoTimeOfDay(timezone);
      if (autoTod !== currentTod) {
        applyBackgroundForTod(autoTod, false);
      }

      const ms = new Date().getMilliseconds();
      clockTimer = window.setTimeout(tickClock, Math.max(150, 1000 - ms + 15));
    }
  };

  // Pan pill button handlers
  const panHandlers: Array<() => void> = [];
  for (const btn of panBtns) {
    const handler = () => {
      const target = btn.dataset.panTarget;
      if (isPanZone(target)) {
        clearHoverDwell();
        setPanZone(target);
      }
    };
    btn.addEventListener('click', handler);
    panHandlers.push(() => btn.removeEventListener('click', handler));
  }

  // Sticky hysteresis hover-glide camera on narrower screens
  const scheduleHoverPan = (target: PanZone, delayMs: number) => {
    if (target === panZone) {
      clearHoverDwell();
      return;
    }
    if (pendingHoverTarget === target) return;
    clearHoverDwell();
    pendingHoverTarget = target;
    hoverDwellTimer = window.setTimeout(() => {
      hoverDwellTimer = null;
      pendingHoverTarget = null;
      if (!disposed) {
        setPanZone(target);
      }
    }, delayMs);
  };

  const handlePointerMove = (e: PointerEvent) => {
    if (!canPan || e.pointerType !== 'mouse' || reducedMotionQuery.matches) {
      return;
    }
    if ((e.target as Element | null)?.closest('.desk-hud')) {
      clearHoverDwell();
      return;
    }
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0) return;
    const rx = (e.clientX - rect.left) / rect.width;

    if (panZone === 'center') {
      if (rx < 0.16) scheduleHoverPan('left', 110);
      else if (rx > 0.84) scheduleHoverPan('right', 110);
      else clearHoverDwell();
    } else if (panZone === 'left') {
      if (rx > 0.84) scheduleHoverPan('right', 110);
      else if (rx > 0.62) scheduleHoverPan('center', 90);
      else clearHoverDwell();
    } else {
      if (rx < 0.16) scheduleHoverPan('left', 110);
      else if (rx < 0.38) scheduleHoverPan('center', 90);
      else clearHoverDwell();
    }
  };

  const handlePointerLeave = () => {
    clearHoverDwell();
  };

  // Horizontal touch swipe for tablets / touchscreens
  const handleTouchStart = (e: TouchEvent) => {
    if (!canPan || e.touches.length !== 1) {
      touchTracking = false;
      return;
    }
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
    touchTracking = true;
  };

  const handleTouchEnd = (e: TouchEvent) => {
    if (!canPan || !touchTracking || e.changedTouches.length === 0) {
      touchTracking = false;
      return;
    }
    touchTracking = false;
    const dx = e.changedTouches[0].clientX - touchStartX;
    const dy = e.changedTouches[0].clientY - touchStartY;
    if (Math.abs(dx) <= 45 || Math.abs(dx) <= Math.abs(dy) * 1.4) return;

    if (dx > 0) {
      setPanZone(panZone === 'right' ? 'center' : 'left');
    } else {
      setPanZone(panZone === 'left' ? 'center' : 'right');
    }
  };

  // Horizontal trackpad wheel step
  const handleWheel = (e: WheelEvent) => {
    if (!canPan) return;
    if (
      Math.abs(e.deltaX) <= Math.abs(e.deltaY) * 1.5 ||
      Math.abs(e.deltaX) <= 22
    ) {
      return;
    }
    const now = performance.now();
    if (now - lastWheelPanAt < 450) return;
    lastWheelPanAt = now;
    clearHoverDwell();

    if (e.deltaX > 0) {
      setPanZone(panZone === 'left' ? 'center' : 'right');
    } else {
      setPanZone(panZone === 'right' ? 'center' : 'left');
    }
  };

  stage.addEventListener('pointermove', handlePointerMove);
  stage.addEventListener('pointerleave', handlePointerLeave);
  stage.addEventListener('touchstart', handleTouchStart, { passive: true });
  stage.addEventListener('touchend', handleTouchEnd, { passive: true });
  stage.addEventListener('wheel', handleWheel, { passive: true });

  const resizeObserver = new ResizeObserver(() => {
    applyScreenLayouts();
  });
  resizeObserver.observe(stage);

  // Initial layout, automatic Seattle lighting sync, live clock, and MacBook player
  applyScreenLayouts();
  const attrTod = stage.dataset.tod;
  if (isTimeOfDay(attrTod)) {
    currentTod = attrTod;
  }
  applyBackgroundForTod(resolveAutoTimeOfDay(timezone), true);
  tickClock();

  const cleanupPlayer = playerRoot ? initLaptopPlayer(playerRoot) : () => {};

  activeCleanup = () => {
    disposed = true;
    clearHoverDwell();
    if (resizeRafOuter !== null) {
      window.cancelAnimationFrame(resizeRafOuter);
      resizeRafOuter = null;
    }
    if (resizeRafInner !== null) {
      window.cancelAnimationFrame(resizeRafInner);
      resizeRafInner = null;
    }
    resizeObserver.disconnect();
    stage.removeEventListener('pointermove', handlePointerMove);
    stage.removeEventListener('pointerleave', handlePointerLeave);
    stage.removeEventListener('touchstart', handleTouchStart);
    stage.removeEventListener('touchend', handleTouchEnd);
    stage.removeEventListener('wheel', handleWheel);
    panHandlers.forEach((fn) => fn());
    viewHandlers.forEach((fn) => fn());
    if (fadeTimer !== null) {
      window.clearTimeout(fadeTimer);
      fadeTimer = null;
    }
    if (clockTimer !== null) {
      window.clearTimeout(clockTimer);
      clockTimer = null;
    }
    cleanupPlayer();
  };
}
