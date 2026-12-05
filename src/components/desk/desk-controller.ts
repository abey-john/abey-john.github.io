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

const SCREENS_CONFIG = deskScreensData as DeskScreensConfig;
const TOD_STORAGE_KEY = 'eebo:desk-tod';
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

function isTimeOfDay(val: string | null | undefined): val is TimeOfDay {
  return (
    val === 'morning' || val === 'day' || val === 'sunset' || val === 'night'
  );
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

  const stage = document.querySelector<HTMLElement>('[data-desk-stage]');
  if (!stage) return;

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
  const todBtns = Array.from(
    stage.querySelectorAll<HTMLButtonElement>('[data-tod-option]')
  );
  const clockRoot = stage.querySelector<HTMLElement>('[data-desk-clock]');
  const todBadge = stage.querySelector<HTMLElement>('[data-desk-tod-badge]');
  const playerRoot = stage.querySelector<HTMLElement>('[data-desk-player]');

  if (!canvas || !bgPrimary || !bgSecondary || screenSlots.length === 0) {
    return;
  }

  const timezone = clockRoot?.dataset.timezone || 'America/Los_Angeles';
  let disposed = false;
  let todMode: 'auto' | TimeOfDay = 'auto';
  let currentTod: TimeOfDay = 'day';
  let fadeSeq = 0;
  let fadeTimer: number | null = null;
  let clockTimer: number | null = null;

  try {
    const saved = sessionStorage.getItem(TOD_STORAGE_KEY);
    if (saved === 'auto' || isTimeOfDay(saved)) {
      todMode = saved;
    }
  } catch {}

  const applyScreenLayouts = () => {
    const viewW = stage.clientWidth;
    const viewH = stage.clientHeight;
    if (viewW <= 0 || viewH <= 0) return;

    const coverScale = Math.max(
      viewW / SCREENS_CONFIG.width,
      viewH / SCREENS_CONFIG.height
    );
    const sceneW = SCREENS_CONFIG.width * coverScale;
    const sceneH = SCREENS_CONFIG.height * coverScale;
    const offsetX = (viewW - sceneW) / 2;
    const offsetY = (viewH - sceneH) * 0.46;

    canvas.style.width = `${sceneW.toFixed(2)}px`;
    canvas.style.height = `${sceneH.toFixed(2)}px`;
    canvas.style.left = `${offsetX.toFixed(2)}px`;
    canvas.style.top = `${offsetY.toFixed(2)}px`;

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

      slot.style.left = `${(minX * coverScale).toFixed(2)}px`;
      slot.style.top = `${(minY * coverScale).toFixed(2)}px`;
      slot.style.width = `${(boxW * coverScale).toFixed(2)}px`;
      slot.style.height = `${(boxH * coverScale).toFixed(2)}px`;
      slot.style.transform = '';
      slot.style.clipPath = `polygon(${pct(tl[0], minX, boxW)} ${pct(tl[1], minY, boxH)}, ${pct(tr[0], minX, boxW)} ${pct(tr[1], minY, boxH)}, ${pct(br[0], minX, boxW)} ${pct(br[1], minY, boxH)}, ${pct(bl[0], minX, boxW)} ${pct(bl[1], minY, boxH)})`;

      const localCorners: ScreenCorners = {
        tl: [(tl[0] - minX) * coverScale, (tl[1] - minY) * coverScale],
        tr: [(tr[0] - minX) * coverScale, (tr[1] - minY) * coverScale],
        br: [(br[0] - minX) * coverScale, (br[1] - minY) * coverScale],
        bl: [(bl[0] - minX) * coverScale, (bl[1] - minY) * coverScale]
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

  const syncTodButtons = () => {
    for (const btn of todBtns) {
      const isCurrent = btn.dataset.todOption === todMode;
      btn.classList.toggle('is-active', isCurrent);
      btn.setAttribute('aria-pressed', isCurrent ? 'true' : 'false');
    }
  };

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

  const setTimeOfDayMode = (mode: 'auto' | TimeOfDay, immediate = false) => {
    todMode = mode;
    stage.setAttribute('data-tod-mode', mode);
    try {
      sessionStorage.setItem(TOD_STORAGE_KEY, mode);
    } catch {}
    syncTodButtons();

    const resolved = mode === 'auto' ? resolveAutoTimeOfDay(timezone) : mode;
    if (resolved !== currentTod || immediate) {
      applyBackgroundForTod(resolved, immediate);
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

      if (todMode === 'auto') {
        const autoTod = resolveAutoTimeOfDay(timezone);
        if (autoTod !== currentTod) {
          applyBackgroundForTod(autoTod, false);
        }
      }

      const ms = new Date().getMilliseconds();
      clockTimer = window.setTimeout(tickClock, Math.max(150, 1000 - ms + 15));
    }
  };

  const todHandlers: Array<() => void> = [];
  for (const btn of todBtns) {
    const handler = () => {
      const val = btn.dataset.todOption;
      if (val === 'auto' || isTimeOfDay(val)) {
        setTimeOfDayMode(val, false);
      }
    };
    btn.addEventListener('click', handler);
    todHandlers.push(() => btn.removeEventListener('click', handler));
  }

  const resizeObserver = new ResizeObserver(() => {
    applyScreenLayouts();
  });
  resizeObserver.observe(stage);

  // Initial layout, lighting sync, live clock, and MacBook player
  applyScreenLayouts();
  const attrTod = stage.dataset.tod;
  if (isTimeOfDay(attrTod)) {
    currentTod = attrTod;
  }
  setTimeOfDayMode(todMode, true);
  tickClock();

  const cleanupPlayer = playerRoot ? initLaptopPlayer(playerRoot) : () => {};

  activeCleanup = () => {
    disposed = true;
    resizeObserver.disconnect();
    todHandlers.forEach((fn) => fn());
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
