import type { LibrarySearch } from '@carrel/client';
import { router } from 'expo-router';

/** All volumes of a series, in its order. The filters that are on go along. */
export const openSeries = (name: string, { has, lacks, audience, by }: LibrarySearch = {}) =>
  router.push({
    pathname: '/books',
    params: {
      title: name,
      series: name,
      ...(has ? { has } : {}),
      ...(lacks ? { lacks } : {}),
      ...(audience ? { audience } : {}),
      ...(by ? { by } : {}),
    },
  });
