import { initAlbumPlayer } from '../music/album-player';

export function initLaptopPlayer(root: HTMLElement): () => void {
  return initAlbumPlayer(root, {
    sourceId: 'desk-laptop',
    dataSelector: '[data-desk-albums]'
  });
}
