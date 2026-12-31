import { OBSERVATIONS_PATH } from '../src/shared/field-observation.ts'
import { SESSION_COOKIE } from './portal_auth.ts'
import type { Hono } from 'hono'
import { captureProtocol } from './capture_rooms.ts'
import { z } from 'zod'
import { liveQuestion, savedQuestion } from './scene_agent/scene.ts'

/** Only relative links, no inferred host, provider configuration, or privileged
 * inventory. A discovery response is never a grant to read or upload. */
export function registerCaptureDiscovery(app: Hono, signed: boolean, mcp: boolean, companion = false) {
  const links = {
    health: '/health',
    capabilities: '/capabilities?versions=0',
    auth: '/authenticate/status',
    openapi: '/api/scan/v1/openapi.json',
    sessions: '/sessions',
    projects: '/projects',
    ...(signed
      ? {
          browser: '/authenticate/oidc',
          device: '/authenticate/device/code',
          deviceToken: '/authenticate/device/token',
          qr: '/authenticate/pair/status',
          account: '/authenticate/whoami',
          logout: '/authenticate/logout',
          startRoom: '/capture/rooms',
          joinRoom: '/capture/rooms/join',
          receipts: '/capture/receipts',
          observations: OBSERVATIONS_PATH,
          observationBrief: OBSERVATIONS_PATH + '/brief',
          status: '/capture/status',
          console: '/capture/console',
          admin: '/capture/admin',
        }
      : {}),
    ...(mcp ? { mcp: '/api/mcp' } : {}),
    ...(companion ? { askSaved: '/worlds/{slug}/ask' } : {}),
    ...(companion && signed ? { askWalk: '/capture/ask', askModels: '/capture/ask/models' } : {}),
  }
  app.get('/api/scan/v1', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({
      version: 1,
      captureProtocol,
      links,
      loginMethods: signed ? ['browser', 'device', 'qr'] : [],
      ...(mcp ? { mcp: { transport: 'streamable-http', credentials: 'place-key', catalog: 'tools/list' } } : {}),
    })
  })

  const text = { type: 'string' }
  const json = (schema: object) => ({ 'application/json': { schema } })
  const response = (description: string, schema: object = { type: 'object' }) => ({
    description,
    content: json(schema),
  })
  const errors = {
    401: { description: 'Sign in' },
    403: { description: 'Insufficient access' },
    404: { description: 'Unavailable' },
  }
  const session = [{ browser: [] }, { app: [] }]
  const boundOwner = {
    name: 'X-Scan-Owner', in: 'header', required: true, schema: text,
    description: 'Percent-encoded signed-in subject at capture. A session must independently match it.',
  }
  const revision = {
    type: 'object', required: ['id', 'updatedAt'], additionalProperties: false,
    properties: { id: { type: 'string', format: 'uuid' }, updatedAt: { type: 'integer' }, receivedAt: { type: 'integer' } },
  }
  const ask = (live: boolean) => ({
    operationId: live ? 'askWalk' : 'askSaved',
    security: session,
    description: live ? 'Signed-in walk. Send provisional counts by known category. Use object for other labels and null planes without tracking.'
      : 'Editor or owner only. Supply one scanId, distinct scanIds, or neither for the whole Place. Choosing modelId also requires a signed-in account.',
    ...(live ? {} : { parameters: [{ name: 'slug', in: 'path', required: true, schema: text }] }),
    requestBody: { required: true, content: json(z.toJSONSchema(live ? liveQuestion : savedQuestion, { io: 'input' })) },
    responses: {
      ...errors,
      200: response('Scene answer with optional navigation suggestions', {
        type: 'object', required: ['answer', 'source', 'mode', 'evidence', 'toolsUsed', 'actions'],
        properties: {
          answer: text, source: text, mode: { enum: ['tools', 'context', 'evidence'] },
          evidence: { type: 'array', items: text }, toolsUsed: { type: 'array', items: text },
          actions: { type: 'array', items: { type: 'object', properties: { id: text, label: text } } },
          ...(live ? {} : { savedText: { type: 'boolean', description: 'The answer has descriptions people saved. Leave it out of the history of a later question.' } }),
        },
      }),
      400: { description: 'Invalid question or scope' }, 409: { description: 'Scene or access changed' },
      413: { description: 'Larger than 32 KiB' }, 429: { description: 'Busy' }, 503: { description: 'Unavailable' },
    },
  })
  const selection = { projectId: text, areaId: { type: ['string', 'null'] }, sessionLabel: text }
  const result = { ...selection, projectName: text, areaName: { type: ['string', 'null'] } }
  const code = { type: 'string', pattern: '^[0-9]{8}$' }
  const room = (issue: boolean) => ({
    security: session,
    operationId: issue ? 'startRoom' : 'joinRoom',
    requestBody: {
      required: true,
      content: json({
        type: 'object',
        properties: issue ? selection : { code },
        required: [issue ? 'projectId' : 'code'],
      }),
    },
    responses: {
      [issue ? '201' : '200']: response(
        issue ? 'Single-use selection, valid for ten minutes' : 'Existing room selected',
        {
          type: 'object',
          properties: issue ? { ...result, code, expiresAt: { type: 'string', format: 'date-time' } } : result,
          required: issue ? [...Object.keys(result), 'code', 'expiresAt'] : Object.keys(result),
        },
      ),
      ...errors,
      400: { description: 'Invalid request' },
      410: { description: 'Expired or changed' },
      429: { description: 'Try later' },
    },
  })
  const id = { name: 'id', in: 'path', required: true, schema: text }
  const receiptParams = captureProtocol.frameReceipt ? [id, {
    name: 'frameIndex', in: 'query', required: false, schema: { type: 'integer', minimum: 0 },
    description: 'Return acceptedFrame with the stored image digest, index, epoch and AR run digest. Unknown tracking values are null. Unverified frames return 404.',
  }] : [id]
  const read = (operationId: string, list = false) => ({
    operationId,
    security: session,
    responses: {
      200: response('Available', list ? { type: 'array', items: { type: 'object' } } : { type: 'object' }),
      ...errors,
    },
  })
  app.get('/api/scan/v1/openapi.json', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({
      openapi: '3.1.0',
      info: { title: 'Companion Scan capture and diagnostics', version: '1.0.0' },
      components: {
        securitySchemes: {
          app: { type: 'http', scheme: 'bearer' },
          browser: { type: 'apiKey', in: 'cookie', name: SESSION_COOKIE },
        },
      },
      paths: {
        ...(companion ? { '/worlds/{slug}/ask': { post: ask(false) } } : {}),
        ...(companion && signed ? {
          '/capture/ask': { post: ask(true) },
          '/capture/ask/models': { get: {
            operationId: 'askModels',
            security: session,
            description: 'Approved chat models for signed-in users. Send a modelId for one live or saved question. A Place edit link alone cannot choose a model.',
            responses: {
              ...errors,
              200: response('Server default first', {
                type: 'object', required: ['defaultModel', 'models'],
                properties: { defaultModel: text, models: { type: 'array', minItems: 1, maxItems: 64, uniqueItems: true, items: text } },
              }),
              503: { description: 'Ask Companion unavailable' },
            },
          } },
        } : {}),
        '/health': { get: { operationId: 'health', responses: { 200: response('Public server status') } } },
        '/api/scan/v1': {
          get: { operationId: 'discover', responses: { 200: response('Available links and protocol versions') } },
        },
        ...(signed
          ? {
              [OBSERVATIONS_PATH]: { get: {
                ...read('listFieldObservations'), parameters: [boundOwner],
                description: 'Private receipt summaries for this account only. Excludes source media and notes.',
              } },
              [OBSERVATIONS_PATH + '/brief']: { post: {
                operationId: 'observationBrief', security: session, parameters: [boundOwner],
                description: 'Draft a checklist brief from one or two explicit saved revisions. No sharing or external model.',
                requestBody: { required: true, content: json({
                  type: 'object', required: ['receipts'], additionalProperties: false,
                  properties: { receipts: { type: 'array', minItems: 1, maxItems: 2, items: revision } },
                }) },
                responses: {
                  ...errors, 400: { description: 'Invalid selection' }, 409: { description: 'Saved revision changed' },
                  200: response('Draft and cited receipts', {
                    type: 'object', required: ['draft', 'sources'],
                    properties: { draft: text, sources: { type: 'array', items: { type: 'object' } } },
                  }),
                },
              } },
              '/capture/status': { get: read('setup') },
              '/capture/admin': { get: read('computeStatus') },
              '/capture/rooms': { post: room(true) },
              '/capture/rooms/join': { post: room(false) },
              '/capture/receipts': { get: read('recentWalks', true) },
              '/capture/receipts/{id}': { get: { ...read('walkReceipt'), parameters: receiptParams } },
              '/capture/receipts/{id}/retry': {
                post: {
                  operationId: 'retryStage',
                  security: session,
                  parameters: [id],
                  requestBody: {
                    required: true,
                    content: json({ type: 'object', properties: { jobId: text }, required: ['jobId'] }),
                  },
                  responses: {
                    202: response('Retry queued'),
                    ...errors,
                    409: { description: 'Stage already replaced or unavailable' },
                  },
                },
              },
            }
          : {}),
      },
    })
  })
}
