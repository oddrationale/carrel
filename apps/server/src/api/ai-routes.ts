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
import { deleteKey, saveKey, testKey } from '../services/ai/key.js';
import { getSpending } from '../services/ai/spending.js';
import { listVoices, previewVoice } from '../services/ai/voices.js';
import {
  approveCeiling,
  cancelJob,
  estimateNarration,
  startNarration,
} from '../services/narration.js';
import { getAlignment } from '../services/derived.js';

const ok = { ok: true as const };
const conflictErr = json(ApiErrorBody, 'Conflict');

export function aiRoutes(ctx: Ctx) {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'get',
      path: '/ai/spending',
      tags: ['ai'],
      description:
        'The month’s AI spending (the one figure Settings, approval and Stop show), the limit, what’s left and running paid jobs.',
      responses: { 200: json(AiSpending), ...errors },
    }),
    async (c) => c.json(await getSpending(ctx), 200),
  );

  r.openapi(
    createRoute({
      method: 'put',
      path: '/ai/key',
      tags: ['ai'],
      description: 'Save the OpenRouter key (stored encrypted; never returned).',
      request: bodyOf(PutAiKeyRequest),
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      await saveKey(ctx, c.req.valid('json').key);
      return c.json(ok, 200);
    },
  );
  r.openapi(
    createRoute({
      method: 'delete',
      path: '/ai/key',
      tags: ['ai'],
      description: 'Remove the saved key (AI features turn off).',
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      await deleteKey(ctx);
      return c.json(ok, 200);
    },
  );
  r.openapi(
    createRoute({
      method: 'post',
      path: '/ai/key/test',
      tags: ['ai'],
      description: 'Check the key with OpenRouter (free).',
      request: optionalBodyOf(z.object({})),
      responses: { 200: json(AiKeyTestResponse), ...errors },
    }),
    async (c) => c.json(await testKey(ctx), 200),
  );

  r.openapi(
    createRoute({
      method: 'get',
      path: '/ai/voices',
      tags: ['ai'],
      responses: { 200: json(VoicesResponse), ...errors },
    }),
    async (c) => c.json(await listVoices(ctx), 200),
  );
  r.openapi(
    createRoute({
      method: 'post',
      path: '/ai/voices/preview',
      tags: ['ai'],
      description:
        'A one-sentence sample (audio/mpeg). Costs a fraction of a cent and counts toward the month’s spending.',
      request: bodyOf(VoicePreviewRequest),
      responses: {
        200: { description: 'MP3', content: { 'audio/mpeg': { schema: z.string() } } },
        402: json(ApiErrorBody, 'Monthly limit reached'),
        ...errors,
      },
    }),
    async (c) => {
      const audio = await previewVoice(ctx, c.req.valid('json'));
      return c.body(new Uint8Array(audio), 200, {
        'Content-Type': 'audio/mpeg',
        'Cache-Control': 'private, max-age=3600',
      });
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/books/{id}/narration/estimate',
      tags: ['narration'],
      description:
        'Estimate a new audiobook (spends nothing). Start it with POST /jobs/narration { estimateId }.',
      request: { params: IdParam, ...bodyOf(NarrationEstimateRequest) },
      responses: { 200: json(NarrationEstimate), ...errors },
    }),
    async (c) =>
      c.json(await estimateNarration(ctx, c.req.valid('param').id, c.req.valid('json')), 200),
  );
  r.openapi(
    createRoute({
      method: 'post',
      path: '/jobs/narration',
      tags: ['narration'],
      description:
        'Start an approved narration (one at a time). Spends up to the estimate’s ceiling.',
      request: bodyOf(StartNarrationRequest),
      responses: { 200: json(Job), 409: conflictErr, ...errors },
    }),
    async (c) => c.json(await startNarration(ctx, c.req.valid('json').estimateId), 200),
  );
  r.openapi(
    createRoute({
      method: 'post',
      path: '/jobs/{id}/cancel',
      tags: ['narration'],
      description:
        'Stop a paid job at the next chunk. The partial audio is deleted; what was spent stays spent.',
      request: { params: IdParam, ...optionalBodyOf(z.object({})) },
      responses: { 200: json(Job), ...errors },
    }),
    async (c) => c.json(await cancelJob(ctx, c.req.valid('param').id), 200),
  );
  r.openapi(
    createRoute({
      method: 'post',
      path: '/jobs/{id}/approve-ceiling',
      tags: ['narration'],
      description: 'Resume a job paused at its ceiling with a higher ceiling.',
      request: { params: IdParam, ...bodyOf(ApproveCeilingRequest) },
      responses: { 200: json(Job), 409: conflictErr, ...errors },
    }),
    async (c) =>
      c.json(
        await approveCeiling(ctx, c.req.valid('param').id, c.req.valid('json').ceilingUsd),
        200,
      ),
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
