/**
 * The options server/main.ts starts its HTTP server with (S-08 of the 2026-12-02 iOS review).
 *
 * A request as a whole has no time limit (`requestTimeout: 0`): Node's default of 300 s would cut off a large upload
 * over a slow link. But Node takes `requestTimeout: 0` to turn its header timeout off too, so a client could open a
 * connection, send half a request line, and hold the socket for as long as it liked. So `headersTimeout` is set on its
 * own: a request's headers must arrive within 60 s, and its body may then take as long as it needs. An ingest upload
 * that stops arriving, or arrives too slowly, is ended by the ingest routes instead (server/multipart_stream.ts,
 * DEFAULT_IDLE_MS and DEFAULT_MIN_BYTES_PER_SECOND).
 *
 * This is the API's own server only. Vite's HTTPS server on :5173, which phones upload through, is node:http2's
 * createSecureServer with allowHTTP1, and Node gives that one a requestTimeout of 300 s for its HTTP/1.1 connections.
 * So an upload that comes through Vite over HTTP/1.1 and takes longer than 5 minutes is still ended there, with 408;
 * over HTTP/2, which browsers negotiate with it, there is no such limit. Setting `server.httpServer.requestTimeout = 0`
 * in a configureServer hook of vite.config.ts, with headersTimeout left at 60 s, would lift it.
 *
 * tests/unit/server/http_server_options.test.ts covers it, Node's limit on a server like Vite's included.
 */

/** How long a request's headers may take to arrive. Node checks every 30 s, so a stalled one is closed within 90. */
export const HEADERS_TIMEOUT_MS = 60_000

export const API_SERVER_OPTIONS = {
  requestTimeout: 0,
  headersTimeout: HEADERS_TIMEOUT_MS,
} as const
