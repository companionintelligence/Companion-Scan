import { stat } from 'node:fs/promises'
import { isNotFound } from './fs_util.ts'

/**
 * Only an opt-in read of an unbuilt layer can be empty. Check the parent after
 * the guarded artifact read so a deleted scan or session still gives a 404.
 * Do not turn an IO failure into an invitation to rebuild the layer.
 */
export async function missingArtifact(
  error: unknown, optional: string | undefined, filename: string, parent: string, message: string,
): Promise<Response> {
  const headers = { 'Cache-Control': 'private, no-store' }
  if (isNotFound(error)) {
    if (optional !== '1' || !filename.endsWith('.manifest.json')) {
      return Response.json({ error: message }, { status: 404, headers })
    }
    try {
      if ((await stat(parent)).isFile()) return new Response(null, { status: 204, headers })
    } catch (cause) {
      if (!isNotFound(cause)) return Response.json({ error: 'Cannot check parent' }, { status: 503, headers })
    }
    return Response.json({ error: message }, { status: 404, headers })
  }
  return Response.json({ error: 'Cannot read artifact' }, { status: 503, headers })
}
