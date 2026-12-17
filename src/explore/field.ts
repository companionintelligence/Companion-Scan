// Run the saved tri-plane NeRF directly in WebGL2. The only inputs are the
// network weights and a calibrated camera. No depth map or room model is read.
import type { WalkPose } from './walk'
import { Euler, Matrix4, Vector3 } from 'three'
import { verifiedField } from './embedded'
import { decodeField } from './weights'

type Model = Awaited<ReturnType<typeof decodeField>>
export type Camera = {
  transform_matrix: number[][]
  w: number
  h: number
  fl_x: number
  fl_y: number
  cx: number
  cy: number
}

const vertex = `#version 300 es
void main(){
  vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position=vec4(2.*p-1.,0.,1.);
}`

// Group four features per texture layer and four neurons per matrix. The
// decoder lives in a std140 uniform block, small enough for WebGL2's minimum.
const fragment = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
uniform sampler2DArray fineGrid, lowGrid;
uniform vec3 center, radius, bg;
uniform mat4 pose;
uniform vec2 viewport;
uniform vec4 lens;
uniform int count;
layout(std140) uniform Field {
  mat4 layer1[48];
  mat4 layer2[32];
  vec4 bias1[8];
  vec4 bias2[4];
  mat4 reflectance[4];
  mat4 colorHead[4];
};
out vec4 pixel;
vec3 logistic(vec3 x){return 1./(1.+exp(-clamp(x,-60.,60.)));}
vec4 feature(vec2 uv, float layer,vec2 dims){
  vec2 a=(uv*(dims.x-1.)+.5)/dims.x;
  vec2 b=(uv*(dims.y-1.)+.5)/dims.y;
  return textureLod(lowGrid,vec3(a,layer),0.)+.4*textureLod(fineGrid,vec3(b,layer),0.);
}
void main(){
  vec2 xy=gl_FragCoord.xy/viewport;
  vec3 local=vec3((xy.x-lens.z)/lens.x,(lens.w-1.+xy.y)/lens.y,-1.);
  vec3 d=normalize(mat3(pose)*local);
  vec3 o=pose[3].xyz;
  vec3 safe=mix(d,vec3(1e-7),lessThan(abs(d),vec3(1e-7)));
  vec3 bound=(center-o+mix(-radius,radius,greaterThanEqual(d,vec3(0))))/safe;
  float stepSize=max(min(min(bound.x,bound.y),bound.z)-.12,.05)/float(count);
  vec2 dims=vec2(textureSize(lowGrid,0).x,textureSize(fineGrid,0).x);
  vec4 view[4];
  for(int i=0;i<4;i++)view[i]=1.+.2*tanh(reflectance[i]*vec4(d,0.));
  float transmittance=1.;
  vec3 rgb=vec3(0);
  for(int t=0;t<256;t++){
    if(t==count || transmittance<.0001)break;
    vec3 p=((o-center)+d*(.12+stepSize*(float(t)+.5)))/radius*.5+.5;
    vec4 f[6];
    f[0]=feature(p.xy,0.,dims);f[1]=feature(p.xy,1.,dims);
    f[2]=feature(p.yz,2.,dims);f[3]=feature(p.yz,3.,dims);
    f[4]=feature(p.xz,4.,dims);f[5]=feature(p.xz,5.,dims);
    vec4 a[8];
    for(int j=0;j<8;j++){
      vec4 val=bias1[j];
      for(int k=0;k<6;k++)val+=layer1[j*6+k]*f[k];
      a[j]=val/(1.+exp(-clamp(val,vec4(-60),vec4(60))));
    }
    vec4 b[4];
    for(int j=0;j<4;j++){
      b[j]=bias2[j];
      for(int k=0;k<8;k++)b[j]+=layer2[j*8+k]*a[k];
    }
    float v=b[0].x-2.;
    float sigma=max(0.,v)+log(1.+exp(-abs(v)));
    float decay=exp(-sigma*stepSize);
    vec3 linear=vec3(0.);
    b[0].x=1.;
    for(int j=0;j<4;j++)linear+=(colorHead[j]*(b[j]*view[j])).rgb;
    rgb+=transmittance*(1.-decay)*logistic(linear);
    transmittance*=decay;
  }
  pixel=vec4(rgb+transmittance*logistic(bg),1.);
}`

export function decoder(weights: Model['weights']) {
  const floats: number[] = []
  const matrix = (at: (r: number, c: number) => number) => {
    for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) floats.push(at(row, col))
  }
  for (const [layer, rows, cols] of [
    [0, 32, 24],
    [2, 16, 32],
  ]) {
    const w = weights['body.' + layer + '.weight']
    for (let r = 0; r < rows; r += 4)
      for (let c = 0; c < cols; c += 4) matrix((i, j) => w[(r + i) * cols + c + j])
  }
  floats.push(...weights['body.0.bias'], ...weights['body.2.bias'])
  for (let k = 0; k < 4; k++)
    matrix((r, c) => (c === 3 || k + r === 0 ? 0 : weights['reflect.weight'][(4 * k + r - 1) * 3 + c]))
  // First feature holds density. Use that component as the constant for the
  // last column of the colour head after computing the transmittance.
  for (let k = 0; k < 4; k++)
    matrix((r, c) => (r === 3 ? 0 : weights['color.0.weight'][r * 16 + ((4 * k + c + 15) % 16)]))
  return new Float32Array(floats)
}

export class FieldView {
  private gl: WebGL2RenderingContext
  private program: WebGLProgram
  private destroyed = false
  private loc(name: string) {
    return this.gl.getUniformLocation(this.program, name)
  }
  constructor(
    readonly canvas: HTMLCanvasElement,
    private model: Model,
  ) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      preserveDrawingBuffer: true,
    })
    if (!gl) throw Error('WebGL 2 unavailable')
    this.gl = gl
    const program = gl.createProgram()
    if (!program) throw Error('WebGL program unavailable')
    this.program = program
    try {
      for (const [type, src] of [
        [gl.VERTEX_SHADER, vertex],
        [gl.FRAGMENT_SHADER, fragment],
      ] as const) {
        const shader = gl.createShader(type)
        if (!shader) throw Error('Shader unavailable')
        gl.shaderSource(shader, src)
        gl.compileShader(shader)
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
          throw Error(gl.getShaderInfoLog(shader) ?? 'Shader failed')
        gl.attachShader(program, shader)
        gl.deleteShader(shader)
      }
      gl.linkProgram(program)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw Error(gl.getProgramInfoLog(program) ?? 'Renderer unavailable')
      gl.useProgram(program)
      const { size, weights } = model
      const data = decoder(weights)
      const index = gl.getUniformBlockIndex(program, 'Field')
      if (
        index === gl.INVALID_INDEX ||
        gl.getActiveUniformBlockParameter(program, index, gl.UNIFORM_BLOCK_DATA_SIZE) !== data.byteLength
      )
        throw Error('Unexpected uniform block layout')
      const ubo = gl.createBuffer()
      gl.bindBuffer(gl.UNIFORM_BUFFER, ubo)
      gl.bufferData(gl.UNIFORM_BUFFER, data, gl.STATIC_DRAW)
      gl.uniformBlockBinding(program, index, 0)
      gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, ubo)
      for (const [unit, key, width, values] of [
        [0, 'fineGrid', size, model.planes],
        [1, 'lowGrid', size / 4, model.coarse],
      ] as const) {
        gl.activeTexture(gl.TEXTURE0 + unit)
        const target = gl.TEXTURE_2D_ARRAY
        gl.bindTexture(target, gl.createTexture())
        gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
        gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        gl.texImage3D(target, 0, gl.RGBA16F, width, width, 6, 0, gl.RGBA, gl.HALF_FLOAT, values)
        gl.uniform1i(this.loc(key), unit)
      }
      for (const name of ['center', 'radius', 'bg']) gl.uniform3fv(this.loc(name), weights[name])
      if (gl.getError() !== gl.NO_ERROR) throw Error('Field upload failed')
    } catch (err) {
      this.dispose()
      throw err
    }
  }
  draw(camera: Camera, yaw: number, pitch: number, delta: Vector3, width: number, samples: number) {
    if (this.destroyed) return
    const gl = this.gl
    if (gl.isContextLost()) throw Error('Renderer stopped')
    const { w, h, fl_x, fl_y, cx, cy } = camera
    const start = new Matrix4().fromArray(camera.transform_matrix.flat()).transpose()
    const pose = start.multiply(new Matrix4().makeRotationFromEuler(new Euler(pitch, yaw, 0, 'YXZ')))
    const p = new Vector3().setFromMatrixPosition(pose).add(delta)
    const { center, radius } = this.model.weights
    for (let i = 0; i < 3; i++) if (Math.abs(p.getComponent(i) - center[i]) >= radius[i]) return
    pose.setPosition(p)
    const height = Math.round((width * h) / w)
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    }
    gl.viewport(0, 0, width, height)
    gl.uniformMatrix4fv(this.loc('pose'), false, pose.elements)
    gl.uniform2f(this.loc('viewport'), width, height)
    gl.uniform4f(this.loc('lens'), fl_x / w, fl_y / h, cx / w, cy / h)
    gl.uniform1i(this.loc('count'), samples)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    if (gl.getError() !== gl.NO_ERROR) throw Error('Render failed')
    const forward = new Vector3(0, 0, -1).transformDirection(pose)
    return { x: p.x, z: p.z, degrees: (Math.atan2(forward.z, forward.x) * 180) / Math.PI }
  }
  dispose() {
    this.destroyed = true
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}

export async function readField(path: string, signal: AbortSignal, embedded = false, roomFile?: ArrayBuffer) {
  const get = async (name: string) => {
    const r = await fetch(path + name, { redirect: 'error', signal })
    if (!r.ok) throw Error('Field file not available')
    return r
  }
  const [model, cameras] = embedded
    ? await (roomFile ? Promise.resolve(roomFile) : get('atlas.glb').then((r) => r.arrayBuffer()))
        .then(verifiedField)
        .then(async ({ weights, cameras }) => [await decodeField(weights), cameras] as const)
    : await Promise.all([
        get('field.npz')
          .then((r) => r.arrayBuffer())
          .then(decodeField),
        get('novel-cameras.json').then((r) => r.json()),
      ])
  const frames: Camera[] = cameras.frames
  if (!Array.isArray(frames) || frames.length !== 4) throw Error('Camera set unavailable')
  for (const c of frames) {
    if (
      ![c.w, c.h, c.fl_x, c.fl_y].every((n) => Number.isFinite(n) && n > 0) ||
      !Number.isFinite(c.cx) ||
      !Number.isFinite(c.cy) ||
      c.h / c.w > 3 ||
      c.h / c.w < 0.3 ||
      c.transform_matrix.length !== 4 ||
      !c.transform_matrix.every((row) => row.length === 4 && row.every(Number.isFinite))
    )
      throw Error('Invalid camera pose')
  }
  return { model, frames }
}

export interface FieldPosition {
  index?: number
  yaw?: number
  pitch?: number
  delta?: Vector3
}
// The walkthrough and field share room axes. Use the current eye position
// only inside the training volume and retain all calibrated camera presets.
function walkCamera(pose: WalkPose, canvas: HTMLCanvasElement, model: Model): Camera | undefined {
  const { center, radius } = model.weights
  const { x, y, z } = pose
  if ([x, y, z].some((n, i) => Math.abs(n - center[i]) >= radius[i])) return
  const h = 1,
    w = Math.max(0.34, Math.min(3, canvas.clientWidth / Math.max(1, canvas.clientHeight)))
  const f = 0.5 / Math.tan((36 * Math.PI) / 180)
  return {
    w,
    h,
    cx: w * 0.5,
    cy: 0.5,
    fl_x: f,
    fl_y: f,
    transform_matrix: [
      [1, 0, 0, x],
      [0, 1, 0, y],
      [0, 0, 1, z],
      [0, 0, 0, 1],
    ],
  }
}

/** One low resolution update per gesture. A more detailed frame follows when
 * movement stops. Keep the last frame while the GPU is still drawing. */
export function interactiveField(
  canvas: HTMLCanvasElement,
  controls: HTMLElement,
  field: Awaited<ReturnType<typeof readField>>,
  failed: () => void,
  locate: (p: { x: number; z: number; degrees: number }) => void,
  state: FieldPosition = {},
  walk?: WalkPose,
) {
  const view = new FieldView(canvas, field.model)
  const extra = walk && walkCamera(walk, canvas, field.model)
  const views = extra ? [...field.frames, extra] : field.frames
  const delta = extra ? new Vector3() : (state.delta?.clone() ?? new Vector3())
  let yaw = extra ? walk!.yaw : (state.yaw ?? 0),
    pitch = extra ? walk!.pitch : (state.pitch ?? 0),
    index = extra ? field.frames.length : (state.index ?? 0),
    active = false,
    x = 0,
    y = 0,
    frame = 0,
    timer = 0
  const render = (preview: boolean) => {
    try {
      const at = view.draw(views[index], yaw, pitch, delta, preview ? 96 : 336, preview ? 64 : 160)
      if (at) {
        if (extra && views[index] === extra && walk) {
          walk.x = at.x
          walk.z = at.z
          walk.yaw = yaw
          walk.pitch = pitch
        } else Object.assign(state, { index, yaw, pitch, delta: delta.clone() })
        locate(at)
      }
    } catch {
      failed()
    }
  }
  const refine = () => {
    cancelAnimationFrame(frame)
    frame = 0
    window.clearTimeout(timer)
    timer = window.setTimeout(() => render(false), 240)
  }
  const update = () => {
    window.clearTimeout(timer)
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0
        render(true)
      })
  }
  const turn = (dx: number, dy: number) => {
    yaw += dx
    pitch = Math.max(-1.5, Math.min(1.5, pitch + dy))
    update()
  }
  const step = (dx: number, dz: number) => {
    const direction = new Vector3(dx, 0, dz).applyAxisAngle(new Vector3(0, 1, 0), yaw)
    const mat = new Matrix4().fromArray(views[index].transform_matrix.flat()).transpose()
    direction.transformDirection(mat)
    const next = delta.clone().addScaledVector(direction, 0.12).clampLength(0, 0.65)
    const p = new Vector3().setFromMatrixPosition(mat).add(next)
    const { center, radius } = field.model.weights
    if (p.toArray().some((n, i) => Math.abs(n - center[i]) >= radius[i])) return
    delta.copy(next)
    update()
  }
  const reset = () => {
    yaw = 0
    pitch = 0
    delta.set(0, 0, 0)
    update()
  }
  canvas.tabIndex = 0
  canvas.setAttribute(
    'aria-label',
    'Live NeRF. Drag or use arrow keys to look around. W A S D moves a short distance.',
  )
  canvas.onpointerdown = (e) => {
    if (!e.isPrimary) return
    canvas.setPointerCapture(e.pointerId)
    active = true
    x = e.clientX
    y = e.clientY
  }
  canvas.onpointermove = (e) => {
    if (!active || !canvas.hasPointerCapture(e.pointerId)) return
    turn((e.clientX - x) * 0.006, (e.clientY - y) * 0.006)
    x = e.clientX
    y = e.clientY
  }
  canvas.onlostpointercapture = () => {
    active = false
    refine()
  }
  canvas.onkeydown = (e) => {
    switch (e.key.toLowerCase()) {
      case 'arrowleft':
        turn(0.13, 0)
        break
      case 'arrowright':
        turn(-0.13, 0)
        break
      case 'arrowup':
        turn(0, 0.13)
        break
      case 'arrowdown':
        turn(0, -0.13)
        break
      case 'w':
        step(0, -1)
        break
      case 's':
        step(0, 1)
        break
      case 'a':
        step(-1, 0)
        break
      case 'd':
        step(1, 0)
        break
      case 'home':
        reset()
        break
      default:
        return
    }
    e.preventDefault()
  }
  canvas.onkeyup = refine
  canvas.onblur = refine
  const move = document.createElement('div')
  move.className = 'move'
  const selector = document.createElement('select')
  selector.setAttribute('aria-label', 'Starting position')
  field.frames.forEach((_, i) => selector.add(new Option('Position ' + (i + 1), String(i))))
  if (extra) selector.add(new Option('Walk view', String(field.frames.length)))
  selector.value = String(index)
  selector.onchange = () => {
    index = Number(selector.value)
    reset()
    refine()
  }
  move.append(selector)
  for (const [name, action] of [
    ['Left', () => turn(0.32, 0)],
    ['Right', () => turn(-0.32, 0)],
    [
      'Look up',
      () => {
        pitch = 1.28
      },
    ],
    [
      'Look down',
      () => {
        pitch = -1.28
      },
    ],
    ['Step closer', () => step(0, -1)],
    ['Step back', () => step(0, 1)],
    ['Reset', reset],
  ] as const) {
    const b = document.createElement('button')
    b.textContent = name
    b.onclick = () => {
      action()
      refine()
    }
    move.append(b)
  }
  controls.prepend(move)
  render(true)
  refine()
  return () => {
    canvas.onblur = null
    canvas.onlostpointercapture = null
    window.clearTimeout(timer)
    cancelAnimationFrame(frame)
    view.dispose()
  }
}
