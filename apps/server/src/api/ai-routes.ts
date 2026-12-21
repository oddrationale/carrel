import { createRoute, z } from '@hono/zod-openapi';
import {
  AiKeyTestResponse,
  AiSpending,
  AlignmentQuery,
  AlignmentResponse,
  ApiErrorBody,
  ApproveCeilingRequest,
  Job,
  NarrationEstimate,
  NarrationEstimateRequest,
  OkResponse,
  PutAiKeyRequest,
  StartNarrationRequest,
  VoicePreviewRequest,
  VoicesResponse,
} from '@carrel/shared';
import type { Ctx } from '../services/context.js';
import { bodyOf, errors, IdParam, json, newRouter, optionalBodyOf } from './common.js';
import { cancelJob, deleteSavedKey, getSpending, narrationGone } from '../services/ai-leftovers.js';
import { getAlignment } from '../services/derived.js';

const ok = { ok: true as const };
const gone = json(ApiErrorBody, 'Carrel no longer makes audiobooks itself');
const REMOVED = 'Kept for installed apps: narration was removed.';

export function aiRoutes(ctx: Ctx) {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'get',
      path: '/ai/spending',
      tags: ['ai'],
      deprecated: true,
      description: 'What Carrel’s own narration cost this month (history; nothing new is added).',
      responses: { 200: json(AiSpending), ...errors },
    }),
    async (c) => c.json(await getSpending(ctx), 200),
  );
  r.openapi(
    createRoute({
      method: 'delete',
      path: '/ai/key',
      tags: ['ai'],
      deprecated: true,
      description: 'Remove an OpenRouter key saved by an earlier version. Nothing uses it.',
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      await deleteSavedKey(ctx);
      return c.json(ok, 200);
    },
  );
  r.openapi(
    createRoute({
      method: 'put',
      path: '/ai/key',
      tags: ['ai'],
      deprecated: true,
      description: REMOVED,
      request: bodyOf(PutAiKeyRequest),
      responses: { 200: json(OkResponse), 410: gone, ...errors },
    }),
    async () => {
      throw narrationGone();
    },
  );
  r.openapi(
    createRoute({
      method: 'post',
      path: '/ai/key/test',
      tags: ['ai'],
      deprecated: true,
      description: REMOVED,
      request: optionalBodyOf(z.object({})),
      responses: { 200: json(AiKeyTestResponse), ...errors },
    }),
    async (c) => c.json({ ok: false, message: narrationGone().message }, 200),
  );
  r.openapi(
    createRoute({
      method: 'get',
      path: '/ai/voices',
      tags: ['ai'],
      deprecated: true,
      description: REMOVED,
      responses: { 200: json(VoicesResponse), ...errors },
    }),
    async (c) => c.json({ groups: [] }, 200),
  );
  r.openapi(
    createRoute({
      method: 'post',
      path: '/ai/voices/preview',
      tags: ['ai'],
      deprecated: true,
      description: REMOVED,
      request: bodyOf(VoicePreviewRequest),
      responses: { 410: gone, ...errors },
    }),
    async () => {
      throw narrationGone();
    },
  );
  r.openapi(
    createRoute({
      method: 'post',
      path: '/books/{id}/narration/estimate',
      tags: ['narration'],
      deprecated: true,
      description: REMOVED,
      request: { params: IdParam, ...bodyOf(NarrationEstimateRequest) },
      responses: { 200: json(NarrationEstimate), 410: gone, ...errors },
    }),
    async () => {
      throw narrationGone();
    },
  );
  r.openapi(
    createRoute({
      method: 'post',
      path: '/jobs/narration',
      tags: ['narration'],
      deprecated: true,
      description: REMOVED,
      request: bodyOf(StartNarrationRequest),
      responses: { 200: json(Job), 410: gone, ...errors },
    }),
    async () => {
      throw narrationGone();
    },
  );
  r.openapi(
    createRoute({
      method: 'post',
      path: '/jobs/{id}/approve-ceiling',
      tags: ['narration'],
      deprecated: true,
      description: REMOVED,
      request: { params: IdParam, ...bodyOf(ApproveCeilingRequest) },
      responses: { 200: json(Job), 410: gone, ...errors },
    }),
    async () => {
      throw narrationGone();
    },
  );
  r.openapi(
    createRoute({
      method: 'post',
      path: '/jobs/{id}/cancel',
      tags: ['jobs'],
      description: 'Stop a job that is adding files, before it starts.',
      request: { params: IdParam, ...optionalBodyOf(z.object({})) },
      responses: { 200: json(Job), 409: json(ApiErrorBody, 'Conflict'), ...errors },
    }),
    async (c) => c.json(await cancelJob(ctx, c.req.valid('param').id), 200),
  );

  r.openapi(
    createRoute({
      method: 'get',
      path: '/editions/{id}/alignment',
      tags: ['editions'],
      description:
        'Read-along spans of an audiobook edition against an ebook edition, sorted by time. Accepts ?t=<token>.',
      request: { params: IdParam, query: AlignmentQuery },
      responses: { 200: json(AlignmentResponse), ...errors },
    }),
    async (c) => {
      const ebook = c.req.valid('query').ebook;
      return c.json(await getAlignment(ctx, c.req.valid('param').id, ebook || undefined), 200);
    },
  );

  return r;
}
