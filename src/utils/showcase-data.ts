import { getCollection, getEntry, render } from 'astro:content';
import { getImage } from 'astro:assets';
import type { SiteConfig } from '../config';
import { getSiteConfig } from '../config';
import type { OnwardLink } from '../components/AboutClassic.astro';
import type {
  DeskAlbumItem,
  DeskLaunchSummary,
  DeskTripSummary
} from '../components/desk/types';
import { getNormalizedAlbumArtistKey } from './audio-preview-matching';
import { getNotionImageMetadata } from './images';
import { sortTripsByDateDesc } from './trips';

export interface HomeNowSummary {
  title?: string;
  dateLabel: string | null;
  isoDate: string | null;
  excerpt: string;
}

type MarkdownContentComponent = Awaited<
  ReturnType<typeof import('astro:content').render>
>['Content'];

export interface ShowcaseData {
  siteConfig: SiteConfig;
  aboutData:
    | {
        title?: string;
        photo?: string;
        photoCaption?: string;
        photoAlt?: string;
        avatar?: string;
      }
    | undefined;
  avatarSrc?: string;
  Content: MarkdownContentComponent | null;
  onwardLinks: OnwardLink[];
  launches: DeskLaunchSummary[];
  homeLaunches: DeskLaunchSummary[];
  cityCount: number;
  parkCount: number;
  landmarkCount: number;
  venueCount: number;
  featuredTrip: DeskTripSummary | null;
  albums: DeskAlbumItem[];
  latestNow: HomeNowSummary | null;
}

export function extractPlainExcerpt(
  markdown?: string,
  maxLength = 240
): string {
  if (!markdown) return '';
  const cleaned = markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length <= maxLength) return cleaned;
  const sliced = cleaned.slice(0, maxLength);
  const lastSpace = sliced.lastIndexOf(' ');
  const trimmed =
    lastSpace > maxLength * 0.6 ? sliced.slice(0, lastSpace) : sliced;
  return `${trimmed.replace(/[,:;.\-–—\s]+$/, '')}\u2026`;
}

function normalizeLaunchUrl(url: string): string {
  if (/^https?:\/\/abey-john\.github\.io\/desk\/?$/i.test(url)) {
    return '/desk/';
  }
  return url;
}

async function resolveCoverUrl(src: string): Promise<string> {
  const meta = await getNotionImageMetadata(src);
  if (!meta) return src;
  const optimized = await getImage({
    src: meta,
    width: 360,
    height: 360,
    format: 'webp',
    quality: 90
  });
  return optimized.src;
}

export async function getShowcaseData(): Promise<ShowcaseData> {
  const siteConfig = await getSiteConfig();
  const timezone = siteConfig.timezone || 'America/Los_Angeles';

  const aboutEntry = await getEntry('about', 'index');
  const { Content } = aboutEntry ? await render(aboutEntry) : { Content: null };
  const aboutData = aboutEntry?.data;
  const avatarSrc = aboutData?.avatar;

  const onwardLinks: OnwardLink[] = [
    {
      href: '/development/',
      title: 'Development',
      description: 'Some of my technical work.',
      key: 'development'
    },
    {
      href: '/travel/',
      title: 'Travel',
      description: "I've got things to do and places to be.",
      key: 'travel'
    },
    {
      href: '/music/',
      title: 'Music',
      description: 'Put the headphones on.',
      key: 'music'
    },
    {
      href: '/now/',
      title: 'Now',
      description: "What I'm currently up to.",
      key: 'now'
    }
  ];

  // Top 3 Development launches:
  // - Desk left monitor (`launches`): top 3 professional-first
  // - Homepage bento (`homeLaunches`): top 2 professional + top 1 personal
  const allLaunches = await getCollection('launches');
  const professionalLaunches = allLaunches
    .filter((item) => item.data.category === 'professional')
    .sort((a, b) => a.data.order - b.data.order);
  const personalLaunches = allLaunches
    .filter((item) => item.data.category === 'personal')
    .sort((a, b) => a.data.order - b.data.order);

  const toLaunchSummary = (
    item: (typeof allLaunches)[number]
  ): DeskLaunchSummary => ({
    id: item.data.id,
    category: item.data.category,
    title: item.data.title,
    role: item.data.role,
    url: normalizeLaunchUrl(item.data.url)
  });

  const sortedAllLaunches = [...professionalLaunches, ...personalLaunches];
  const launches: DeskLaunchSummary[] = sortedAllLaunches
    .slice(0, 3)
    .map(toLaunchSummary);

  const selectedHomeLaunches = [
    ...professionalLaunches.slice(0, 2),
    ...personalLaunches.slice(0, 1)
  ];
  const selectedHomeIds = new Set(
    selectedHomeLaunches.map((item) => item.data.id)
  );
  for (const item of sortedAllLaunches) {
    if (selectedHomeLaunches.length >= 3) break;
    if (!selectedHomeIds.has(item.data.id)) {
      selectedHomeLaunches.push(item);
      selectedHomeIds.add(item.data.id);
    }
  }
  const homeLaunches: DeskLaunchSummary[] =
    selectedHomeLaunches.map(toLaunchSummary);

  // Travel summary
  const allPlaces = await getCollection('places');
  const cityCount = allPlaces.filter((p) => p.data.type === 'city').length;
  const parkCount = allPlaces.filter((p) => p.data.type === 'park').length;
  const landmarkCount = allPlaces.filter(
    (p) => p.data.type === 'landmark'
  ).length;
  const venueCount = allPlaces.filter((p) => p.data.type === 'venue').length;

  const allTrips = await getCollection('trips');
  const tripsWithStops = sortTripsByDateDesc(
    allTrips.filter((t) => t.data.stops.length > 0)
  );
  const latestTripEntry = tripsWithStops[0] ?? null;
  const featuredTrip: DeskTripSummary | null = latestTripEntry
    ? {
        name: latestTripEntry.data.name,
        date: latestTripEntry.data.date,
        stopsCount: latestTripEntry.data.stops.length,
        distanceMiles: latestTripEntry.data.distanceMiles,
        firstStop: latestTripEntry.data.stops[0].name,
        lastStop:
          latestTripEntry.data.stops[latestTripEntry.data.stops.length - 1].name
      }
    : null;

  // Album rotation: Spotlight + Recent Listen + sorted Vinyl Wall (deduplicated)
  const musicEntry = await getEntry('music', 'content');
  const albums: DeskAlbumItem[] = [];
  const seenAlbumKeys = new Set<string>();

  if (musicEntry?.data) {
    const { recommendation, recentListen, vinyl = [] } = musicEntry.data;
    const ratingMax = siteConfig.ratingMax || 10;

    const pushUniqueAlbum = async (candidate: DeskAlbumItem) => {
      const key = getNormalizedAlbumArtistKey(
        candidate.title,
        candidate.artist
      );
      if (seenAlbumKeys.has(key)) return;
      seenAlbumKeys.add(key);
      candidate.cover = await resolveCoverUrl(candidate.cover);
      albums.push(candidate);
    };

    if (recommendation) {
      await pushUniqueAlbum({
        id: 'spotlight',
        badge: 'Spotlight',
        title: recommendation.title,
        artist: recommendation.artist,
        cover: recommendation.cover,
        rating: recommendation.rating,
        ratingMax,
        previewUrl: recommendation.previewUrl,
        previewTrack: recommendation.previewTrack
      });
    }

    if (recentListen) {
      await pushUniqueAlbum({
        id: 'recent',
        badge: 'Recent Listen',
        title: recentListen.title,
        artist: recentListen.artist,
        cover: recentListen.cover,
        rating: recentListen.rating,
        ratingMax,
        previewUrl: recentListen.previewUrl,
        previewTrack: recentListen.previewTrack
      });
    }

    const getSortKey = (name: string) =>
      (name || '')
        .replace(/^the\s+/i, '')
        .trim()
        .toLowerCase();

    const sortedVinyl = [...vinyl].sort((a, b) => {
      const artistCmp = getSortKey(a.artist).localeCompare(
        getSortKey(b.artist),
        undefined,
        { sensitivity: 'base' }
      );
      if (artistCmp !== 0) return artistCmp;
      return (a.title || '').localeCompare(b.title || '', undefined, {
        sensitivity: 'base'
      });
    });

    for (let i = 0; i < sortedVinyl.length; i++) {
      const v = sortedVinyl[i];
      await pushUniqueAlbum({
        id: `vinyl-${i}`,
        badge: 'Vinyl Wall',
        title: v.title,
        artist: v.artist,
        cover: v.cover,
        previewUrl: v.previewUrl,
        previewTrack: v.previewTrack
      });
    }
  }

  // Latest Now snapshot
  const allNow = await getCollection('now');
  const sortedNow = [...allNow].sort(
    (a, b) => b.data.date.getTime() - a.data.date.getTime()
  );
  const currentNow =
    sortedNow.find((entry) => entry.data.isCurrent) ?? sortedNow[0] ?? null;

  const latestNow: HomeNowSummary | null = currentNow
    ? {
        title: currentNow.data.title,
        dateLabel: new Intl.DateTimeFormat('en-US', {
          month: 'long',
          day: 'numeric',
          year: 'numeric',
          timeZone: timezone
        }).format(currentNow.data.date),
        isoDate: currentNow.data.date.toISOString().split('T')[0],
        excerpt:
          extractPlainExcerpt(currentNow.body) ||
          currentNow.data.status ||
          currentNow.data.title ||
          'Currently updating...'
      }
    : null;

  return {
    siteConfig,
    aboutData,
    avatarSrc,
    Content,
    onwardLinks,
    launches,
    homeLaunches,
    cityCount,
    parkCount,
    landmarkCount,
    venueCount,
    featuredTrip,
    albums,
    latestNow
  };
}
