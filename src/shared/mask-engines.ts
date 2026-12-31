/** Jobs accept only these stable IDs. Model names, weights and devices stay operator-controlled. */
export const MASK_ENGINES = [
  { id: 'grounded-sam2', label: 'Grounded SAM 2', kind: 'prompt',
    description: 'Find objects by name, including items outside the standard COCO classes.' },
  { id: 'room-crosscheck', label: 'Indoor cross-check', kind: 'indoor',
    description: 'Compare RF-DETR Small and Grounded SAM 2. Capture overlapping views with depth. Uncertain detections stay in photos. Takes two passes.' },
  { id: 'rf-detr-seg-nano', label: 'RF-DETR-Seg Nano', kind: 'coco',
    description: 'Quick first pass over common objects. Lowest compute in the RF-DETR group.' },
  { id: 'rf-detr-seg-small', label: 'RF-DETR-Seg Small', kind: 'coco',
    description: 'A higher resolution pass for common objects with a modest compute budget.' },
  { id: 'rf-detr-seg-medium', label: 'RF-DETR-Seg Medium', kind: 'coco',
    description: 'More image detail for smaller objects. Allow extra processing time.' },
  { id: 'rf-detr-seg-large', label: 'RF-DETR-Seg Large', kind: 'coco',
    description: 'Highest resolution RF-DETR option here. Try it for fine edges and crowded scenes.' },
  { id: 'eomt-small-coco', label: 'EoMT Small', kind: 'coco',
    description: 'Segment objects and room surfaces together. Surface masks stay in the frame for review.' },
  { id: 'libreyolo26-seg', label: 'LibreYOLO26 Seg', kind: 'onnx',
    description: 'Common objects on the CPU or an NVIDIA GPU. Its score also rates how well each mask fits.' },
  { id: 'yolo26-seg', label: 'YOLO26 Seg', kind: 'onnx',
    description: 'Local ONNX instance masks. Use the class names from the installed export.' },
  { id: 'yolo11-seg', label: 'YOLO11 Seg', kind: 'onnx',
    description: 'Compare an existing YOLO11 segmentation export using its own class list.' },
  { id: 'yolov8-seg', label: 'YOLOv8 Seg', kind: 'onnx',
    description: 'Use a previously trained YOLOv8 segmentation export with its own class list.' },
  { id: 'megadetector-sam2', label: 'MegaDetector + SAM 2', kind: 'wildlife',
    description: 'Animal sightings only. Use BioCLIP for optional identification suggestions.' },
] as const

// Explicit filters only. The default continues to include every supported label.
export const ROOM_OBJECTS = 'chair, couch, bed, dining table, potted plant, tv, laptop, keyboard, bottle, cup, microwave, oven, sink, refrigerator, book, vase'
export const ROOM_SURFACES = 'floor, wall, ceiling'

export type MaskEngineId = typeof MASK_ENGINES[number]['id']

export function isMaskEngine(id: unknown): id is MaskEngineId {
  return MASK_ENGINES.some(e => e.id === id)
}

export function maskEngineName(id: unknown): string {
  return MASK_ENGINES.find(e => e.id === id)?.label ?? MASK_ENGINES[0].label
}

export function isCocoEngine(id: unknown): boolean {
  return MASK_ENGINES.some(e => e.id === id && e.kind === 'coco')
}

export function isOnnxEngine(id: unknown): boolean {
  return MASK_ENGINES.some(e => e.id === id && e.kind === 'onnx')
}
