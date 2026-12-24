import { API_LEVEL, API_LEVEL_HEADER } from '@carrel/client';
import type { Route } from 'playwright-core';

/** Answers as the server does: without its level, an answer isn't Carrel's. */
export const answer = (route: Route, how: Parameters<Route['fulfill']>[0]) =>
  route.fulfill({ ...how, headers: { [API_LEVEL_HEADER]: String(API_LEVEL), ...how?.headers } });
