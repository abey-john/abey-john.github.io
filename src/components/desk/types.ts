export type TimeOfDay = 'morning' | 'day' | 'sunset' | 'night';

export type ScreenKey = 'left' | 'center' | 'laptop';

export type Point2D = [number, number];

export interface ScreenCorners {
  tl: Point2D;
  tr: Point2D;
  br: Point2D;
  bl: Point2D;
}

export interface ScreenQuad {
  logicalWidth: number;
  logicalHeight: number;
  corners: ScreenCorners;
}

export interface DeskScreensConfig {
  width: number;
  height: number;
  screens: Record<ScreenKey, ScreenQuad>;
}

export interface DeskAlbumItem {
  id: string;
  badge: 'Spotlight' | 'Recent Listen' | 'Vinyl Wall';
  title: string;
  artist: string;
  cover: string;
  rating?: number;
  ratingMax?: number;
  previewUrl?: string;
  previewTrack?: string;
}

export interface DeskLaunchSummary {
  id: string;
  category: 'professional' | 'personal';
  title: string;
  role: string;
  url: string;
}

export interface DeskTripSummary {
  name: string;
  date?: string;
  stopsCount: number;
  distanceMiles: number;
  firstStop: string;
  lastStop: string;
}
