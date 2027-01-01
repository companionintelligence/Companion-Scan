// The same fixture contract is used by Companion Scan and Companion Compass.
export interface XYZ { x: number; y: number; z: number }
export interface Pose { position: XYZ; rotation: XYZ & { w: number }; timestamp: number }
export interface Frame extends Pose { width: number; height: number; fov: number; t: number }
export type Triple = [number, number, number];
interface ObjectBase {
  id: string;
  objectId: string;
  label: string;
  position: Triple;
}
interface MaskObservation extends ObjectBase {
  maskId: string;
  confidence: number;
  placement: 'hit-test' | 'depth';
  ray: Triple;
  rangeM: number;
  bbox: [number, number, number, number];
  pixel: [number, number];
  maskIoU: number;
  /** Source perspective indices for detector replay. Omitted for reviewed fixtures. */
  views?: number[];
  recognition?: import('../shared/recognition').RecognitionEvidence;
  maskSha256: string;
}
interface RoomAnchor extends ObjectBase {
  anchor: string;
  size: Triple;
  quaternion: [number, number, number, number];
  placement: 'scene-volume' | 'scene-plane';
}
export type Observation = MaskObservation | RoomAnchor;
interface EnvironmentBase {
  name: string;
  title: string;
  yaw: number;
  origin: {lat: number; lon: number; altitude: number};
  reachM: number;
  projection: unknown;
}
interface Panorama extends EnvironmentBase {
  room?: never;
  objects: MaskObservation[];
  frameSha256: string;
  model: string;
  models: Record<string, string>;
  depthRevision: string;
  exrSha256: string;
  gridSha256: string;
  textureSha256: string;
  source: string;
}
export interface SimulatorRoom extends EnvironmentBase {
  room: 'quest' | 'pico';
  format: 'companion-room/1';
  sourceSha256: string;
  cameraOrigin: Triple;
  objects: RoomAnchor[];
  positions: string;
  indices: string;
  uv: string;
  texture: string;
}
export type Environment = Panorama | SimulatorRoom;
export interface SimulationSurface {
  positions: Float32Array;
  indices: Uint32Array;
  uv: Float32Array;
}
export interface SimulationContext {
  /** Display only. Raycasts always read the original arrays below. */
  previewSurface?(surface: SimulationSurface): void;
  env: Environment;
  overlay: HTMLCanvasElement;
  positions: Float32Array;
  indices: Uint32Array;
  texture: { image: HTMLImageElement; uv: Float32Array };
  actions: HTMLElement;
}
export interface SimulationLayer {
  objects: Observation[];
  render?(frame: Frame): void;
  dispose(): void;
}
export interface SimulationApp {
  app: 'Scan' | 'Compass';
  mount(context: SimulationContext): Promise<SimulationLayer>;
}

export function poseAt(env: Environment, t: number): Pose {
  const phase = t * Math.PI * 2;
  const yaw = env.yaw * Math.PI / 180;
  const heading = yaw - Math.sin(phase) * Math.PI / 15;
  const side = -Math.sin(phase) * env.reachM;
  const forward = .72 * env.reachM * Math.sin(phase / 2) ** 2;
  return {
    position: {
      x: side * Math.cos(yaw) + forward * Math.sin(yaw),
      y: .012 * Math.sin(phase * 4),
      z: side * Math.sin(yaw) - forward * Math.cos(yaw),
    },
    rotation: {x: 0, y: -Math.sin(heading / 2), z: 0, w: Math.cos(heading / 2)},
    timestamp: Math.round(t * 6000),
  };
}

export async function startSimulation(app: SimulationApp): Promise<void> {
  const { mountStudio } = await import('./view');
  await mountStudio(app);
}
