import { SESSION_COOKIE } from './portal_auth.ts'
import type { Hono } from 'hono'
import { captureProtocol } from './capture_rooms.ts'

/** Only relative links, no inferred host, provider configuration, or privileged
 * inventory. A discovery response is never a grant to read or upload. */
export function registerCaptureDiscovery(app: Hono, signed: boolean, mcp: boolean) {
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
          status: '/capture/status',
          console: '/capture/console',
          admin: '/capture/admin',
        }
      : {}),
    ...(mcp ? { mcp: '/api/mcp' } : {}),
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
        '/health': { get: { operationId: 'health', responses: { 200: response('Public server status') } } },
        '/api/scan/v1': {
          get: { operationId: 'discover', responses: { 200: response('Available links and protocol versions') } },
        },
        ...(signed
          ? {
              '/capture/status': { get: read('setup') },
              '/capture/admin': { get: read('computeStatus') },
              '/capture/rooms': { post: room(true) },
              '/capture/rooms/join': { post: room(false) },
              '/capture/receipts': { get: read('recentWalks', true) },
              '/capture/receipts/{id}': { get: { ...read('walkReceipt'), parameters: [id] } },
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
