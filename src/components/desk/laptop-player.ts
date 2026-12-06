import {
  invalidateCachedAlbumPreview,
  resolveAlbumPreview
} from '../music/audio-preview';
import type { DeskAlbumItem } from './types';

const MAX_PREVIEW_SECONDS = 30;

export function initLaptopPlayer(root: HTMLElement): () => void {
  const dataEl = root.querySelector<HTMLScriptElement>('[data-desk-albums]');
  if (!dataEl) return () => {};

  let albums: DeskAlbumItem[] = [];
  try {
    albums = JSON.parse(dataEl.textContent || '[]');
  } catch {
    return () => {};
  }

  if (!Array.isArray(albums) || albums.length === 0) {
    return () => {};
  }

  const badgeEl = root.querySelector<HTMLElement>('[data-player-badge]');
  const counterEl = root.querySelector<HTMLElement>('[data-player-counter]');
  const ambientEl = root.querySelector<HTMLImageElement>(
    '[data-player-ambient]'
  );
  const coverEl = root.querySelector<HTMLImageElement>('[data-player-cover]');
  const titleEl = root.querySelector<HTMLElement>('[data-player-title]');
  const artistEl = root.querySelector<HTMLElement>('[data-player-artist]');
  const ratingEl = root.querySelector<HTMLElement>('[data-player-rating]');
  const statusEl = root.querySelector<HTMLElement>('[data-player-status]');
  const elapsedEl = root.querySelector<HTMLElement>('[data-player-elapsed]');
  const scrubberEl = root.querySelector<HTMLElement>('[data-player-scrubber]');
  const progressEl = root.querySelector<HTMLElement>(
    '[data-player-progress-fill]'
  );
  const prevBtn = root.querySelector<HTMLButtonElement>('[data-player-prev]');
  const nextBtn = root.querySelector<HTMLButtonElement>('[data-player-next]');
  const toggleBtn = root.querySelector<HTMLButtonElement>(
    '[data-player-toggle]'
  );

  let currentIndex = 0;
  let audio: HTMLAudioElement | null = null;
  let audioIndex: number | null = null;
  let abortController: AbortController | null = null;
  let disposed = false;

  const formatSeconds = (seconds: number) => {
    const clamped = Math.max(0, Math.floor(seconds));
    return `0:${String(clamped).padStart(2, '0')}`;
  };

  const setProgress = (pct: number) => {
    if (progressEl) {
      progressEl.style.width = `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`;
    }
  };

  const resetPlaybackState = () => {
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      audio = null;
    }
    audioIndex = null;
    root.classList.remove(
      'is-playing',
      'is-loading',
      'is-paused',
      'has-status'
    );
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-pressed', 'false');
    }
    if (elapsedEl) {
      elapsedEl.textContent = '0:00';
    }
    setProgress(0);
  };

  const showUnavailableStatus = () => {
    resetPlaybackState();
    root.classList.add('has-status');
    if (statusEl) statusEl.textContent = 'Preview unavailable';
  };

  const renderCurrentAlbum = () => {
    const item = albums[currentIndex];
    if (!item) return;

    root.classList.remove('has-status');

    if (badgeEl) badgeEl.textContent = item.badge;
    if (counterEl)
      counterEl.textContent = `${currentIndex + 1} / ${albums.length}`;
    if (ambientEl) {
      ambientEl.src = item.cover;
    }
    if (coverEl) {
      coverEl.src = item.cover;
      coverEl.alt = `${item.title} by ${item.artist}`;
    }
    if (titleEl) titleEl.textContent = item.title;
    if (artistEl) artistEl.textContent = item.artist;

    if (ratingEl) {
      if (item.rating !== undefined) {
        ratingEl.hidden = false;
        ratingEl.textContent = `${item.rating} / ${item.ratingMax ?? 10}`;
      } else {
        ratingEl.hidden = true;
        ratingEl.textContent = '';
      }
    }

    if (statusEl) {
      statusEl.textContent = item.previewTrack
        ? `Sample: ${item.previewTrack}`
        : '30s audio preview';
    }

    if (toggleBtn) {
      toggleBtn.setAttribute('aria-label', `Play preview of ${item.title}`);
    }
  };

  const stepAlbum = (delta: number) => {
    if (albums.length <= 1) return;
    resetPlaybackState();
    currentIndex = (currentIndex + delta + albums.length) % albums.length;
    renderCurrentAlbum();
  };

  const playUrlForIndex = async (
    url: string,
    targetIndex: number,
    allowLiveHeal: boolean
  ) => {
    if (disposed || currentIndex !== targetIndex) return;

    const item = albums[targetIndex];
    const nextAudio = new Audio(url);
    audio = nextAudio;
    audioIndex = targetIndex;

    nextAudio.addEventListener('timeupdate', () => {
      if (disposed || audio !== nextAudio) return;
      const cur = nextAudio.currentTime || 0;
      if (cur >= MAX_PREVIEW_SECONDS) {
        resetPlaybackState();
        renderCurrentAlbum();
        return;
      }

      if (cur >= MAX_PREVIEW_SECONDS - 1.5) {
        try {
          nextAudio.volume = Math.max(
            0,
            Math.min(1, (MAX_PREVIEW_SECONDS - cur) / 1.5)
          );
        } catch {}
      } else if (nextAudio.volume < 1) {
        try {
          nextAudio.volume = 1;
        } catch {}
      }

      if (elapsedEl) {
        elapsedEl.textContent = formatSeconds(
          Math.min(MAX_PREVIEW_SECONDS, cur)
        );
      }
      setProgress((cur / MAX_PREVIEW_SECONDS) * 100);
    });

    nextAudio.addEventListener('ended', () => {
      if (audio === nextAudio) {
        resetPlaybackState();
        renderCurrentAlbum();
      }
    });

    nextAudio.addEventListener('play', () => {
      if (audio === nextAudio) {
        root.classList.remove('is-loading', 'is-paused');
        root.classList.add('is-playing');
        toggleBtn?.setAttribute('aria-pressed', 'true');
      }
    });

    nextAudio.addEventListener('pause', () => {
      if (audio === nextAudio && !nextAudio.ended) {
        root.classList.remove('is-playing');
        root.classList.add('is-paused');
        toggleBtn?.setAttribute('aria-pressed', 'false');
      }
    });

    nextAudio.addEventListener('error', async () => {
      if (disposed || audio !== nextAudio) return;
      if (allowLiveHeal && item) {
        invalidateCachedAlbumPreview({
          title: item.title,
          artist: item.artist
        });
        root.classList.add('is-loading');
        root.classList.remove('is-playing');
        abortController = new AbortController();
        try {
          const freshUrl = await resolveAlbumPreview(
            { title: item.title, artist: item.artist },
            abortController.signal,
            'itseebo',
            { bypassCache: true }
          );
          if (disposed || currentIndex !== targetIndex) return;
          if (freshUrl) {
            item.previewUrl = freshUrl;
            await playUrlForIndex(freshUrl, targetIndex, false);
            return;
          }
        } catch (err: any) {
          if (err?.name === 'AbortError') return;
        }
      }
      showUnavailableStatus();
    });

    try {
      await nextAudio.play();
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        showUnavailableStatus();
      }
    }
  };

  const handleTogglePlay = async () => {
    const item = albums[currentIndex];
    if (!item) return;

    if (audio && audioIndex === currentIndex) {
      if (audio.paused) {
        window.dispatchEvent(
          new CustomEvent('music:stop-other-audio', {
            detail: { source: 'desk-laptop' }
          })
        );
        try {
          await audio.play();
        } catch {}
      } else {
        audio.pause();
      }
      return;
    }

    const activeIdx = currentIndex;
    resetPlaybackState();
    window.dispatchEvent(
      new CustomEvent('music:stop-other-audio', {
        detail: { source: 'desk-laptop' }
      })
    );

    if (item.previewUrl) {
      root.classList.add('is-loading');
      await playUrlForIndex(item.previewUrl, activeIdx, true);
      return;
    }

    root.classList.add('is-loading');
    if (statusEl) statusEl.textContent = 'Resolving preview...';
    abortController = new AbortController();

    try {
      const url = await resolveAlbumPreview(
        { title: item.title, artist: item.artist },
        abortController.signal
      );
      if (disposed || currentIndex !== activeIdx) return;

      if (!url) {
        showUnavailableStatus();
        return;
      }

      item.previewUrl = url;
      if (statusEl) {
        statusEl.textContent = item.previewTrack
          ? `Sample: ${item.previewTrack}`
          : '30s audio preview';
      }
      await playUrlForIndex(url, activeIdx, false);
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      showUnavailableStatus();
    }
  };

  const onPrevClick = () => stepAlbum(-1);
  const onNextClick = () => stepAlbum(1);
  const onToggleClick = () => {
    void handleTogglePlay();
  };
  const onScrubberClick = (e: MouseEvent) => {
    if (
      !scrubberEl ||
      !audio ||
      audioIndex !== currentIndex ||
      !Number.isFinite(audio.duration) ||
      audio.duration <= 0
    ) {
      return;
    }
    const rect = scrubberEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(
      0,
      Math.min(1, (e.clientX - rect.left) / rect.width)
    );
    const maxCap = Math.min(MAX_PREVIEW_SECONDS, audio.duration);
    const nextTime = ratio * maxCap;
    audio.currentTime = nextTime;
    if (elapsedEl) {
      elapsedEl.textContent = formatSeconds(nextTime);
    }
    setProgress((nextTime / MAX_PREVIEW_SECONDS) * 100);
  };
  const onExternalStop = (e: Event) => {
    if ((e as CustomEvent).detail?.source !== 'desk-laptop') {
      resetPlaybackState();
      renderCurrentAlbum();
    }
  };

  prevBtn?.addEventListener('click', onPrevClick);
  nextBtn?.addEventListener('click', onNextClick);
  toggleBtn?.addEventListener('click', onToggleClick);
  scrubberEl?.addEventListener('click', onScrubberClick);
  window.addEventListener('music:stop-other-audio', onExternalStop);

  return () => {
    disposed = true;
    resetPlaybackState();
    prevBtn?.removeEventListener('click', onPrevClick);
    nextBtn?.removeEventListener('click', onNextClick);
    toggleBtn?.removeEventListener('click', onToggleClick);
    scrubberEl?.removeEventListener('click', onScrubberClick);
    window.removeEventListener('music:stop-other-audio', onExternalStop);
  };
}
