import { queryOptions } from '@tanstack/react-query';
import { api, qk } from './api';

export const viewsOptions = queryOptions({
  queryKey: qk.views,
  queryFn: api.views,
});
