/** Static identifiers only. A request can never supply a worker, checkpoint path or command line. */
export const OBJECT_MESH_ENGINES = {
  observed: 'Visible surface from depth',
  'sam-3d-objects': 'SAM 3D Objects',
  trellis2: 'TRELLIS.2',
  'direct3d-v3': 'Direct3D-V3',
  'hunyuan3d-2.1': 'Hunyuan3D 2.1 Shape',
} as const
export type ObjectMeshEngine = keyof typeof OBJECT_MESH_ENGINES

export function meshRequestProblem(payload: Record<string, unknown>): string | null {
  if (Object.keys(payload).some(k => !['engine', 'objectId', 'source', 'requestedAt'].includes(k))) {
    return 'object-mesh accepts only engine and objectId.'
  }
  if (typeof payload.engine !== 'string' || !Object.hasOwn(OBJECT_MESH_ENGINES, payload.engine)) return 'Select an object mesh engine.'
  if (typeof payload.objectId !== 'string' || !/^rgbd-[a-f0-9]{24}$/.test(payload.objectId)) return 'Select a current depth-backed object tag.'
  return null
}
