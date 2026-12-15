// Equirectangular grid, +X east, +Y up, -Z north. Two cut flags keep the original
// silhouette when rounding the radius to 0.5 mm would otherwise change a triangle.
const width = 512;
const height = 256;
const stride = width + 1;
const vertices = stride * (height + 1);
export const gridSize = vertices * 2 + width * height / 4;

export function decodeGrid(buffer: ArrayBuffer) {
  if (buffer.byteLength !== gridSize) throw new Error('Incomplete depth grid.');
  const data = new DataView(buffer);
  const positions = new Float32Array(vertices * 3);
  const uv = new Float32Array(vertices * 2);
  const faces = new Uint32Array(width * height * 6);
  let next = 0;
  for (let y = 0; y <= height; y++) {
    const pitch = Math.PI * (.5 - y / height);
    const horizontal = Math.cos(pitch);
    for (let x = 0; x <= width; x++) {
      const i = y * stride + x;
      const yaw = 2 * Math.PI * (x / width - .5);
      const r = data.getUint16(2 * i, true) / 2000;
      if (!r) throw new Error('Zero depth in simulation.');
      positions.set([r * horizontal * Math.sin(yaw), r * Math.sin(pitch), -r * horizontal * Math.cos(yaw)], i * 3);
      uv.set([x / width, 1 - y / height], i * 2);
      if (x === width || y === height) continue;
      const cell = y * width + x;
      const flags = data.getUint8(vertices * 2 + (cell >> 2)) >> (2 * (cell % 4));
      if (flags & 1) {
        faces.set([i, i + stride, i + 1], next);
        next += 3;
      }
      if (flags & 2) {
        faces.set([i + stride, i + stride + 1, i + 1], next);
        next += 3;
      }
    }
  }
  if (!next) throw new Error('Empty simulation mesh.');
  return {positions, indices: faces.subarray(0, next), uv};
}
