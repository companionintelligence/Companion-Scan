/** Editable starting lists for Grounded SAM 2. Only the visible names go to the server. */
export const MASK_PRESETS = [
  {
    view: 'Wide views', id: 'garden-wide', label: 'Garden',
    focusLabels: ['shrub'],
    prompt: 'flower, shrub, tree, lawn, garden hose, hedge, fence, swimming pool, house, plant pot',
    guidance: 'Walk around the bed. Include fences and paths to locate each planting.',
  },
  {
    view: 'Wide views', id: 'forest-wide', label: 'Forest',
    focusLabels: ['tree trunk', 'rock'],
    prompt: 'tree trunk, tree stump, rock, branch, forest path, moss, bush, fallen log',
    guidance: 'Keep the path and a few distinctive trunks in overlapping views.',
  },
  {
    view: 'Wide views', id: 'kitchen-wide', label: 'Kitchen',
    focusLabels: ['cabinet'],
    prompt: 'refrigerator, oven, sink, kitchen counter, cabinet, dining table, chair, kettle, bowl, bottle, mug, flower',
    guidance: 'Include the counters and appliances from opposite corners.',
  },
  {
    view: 'Wide views', id: 'pc-workspace-wide', label: 'PC workspace',
    focusLabels: ['computer case'],
    prompt: 'computer case, computer monitor, keyboard, mouse, desk, chair, desk lamp, headphones, cable, fan',
    guidance: 'Show the desk and computer from both sides, including the cables.',
  },
  {
    view: 'Wide views', id: 'workshop-wide', label: 'Workshop',
    focusLabels: ['shelving unit'],
    prompt: 'work glove, power saw, shelving unit, fluorescent light, hanging bag, screwdriver, cable, workbench, hammer, drill, wrench, vise, saw, bag, shelf',
    guidance: 'Include each shelf and the full workbench before moving in on tools.',
  },
  {
    view: 'Close-ups', id: 'garden', label: 'Garden',
    focusLabels: ['flower', 'leaf'],
    prompt: 'flower, leaf, seedling, shrub, fruit, vegetable, plant pot, raised bed, watering can, garden tool',
    guidance: 'Show the whole bed from two sides, then move closer to leaves and flowers.',
  },
  {
    view: 'Close-ups', id: 'forest', label: 'Forest',
    focusLabels: ['mushroom', 'fern'],
    prompt: 'tree trunk, fallen log, stump, fern, moss, mushroom, pine cone, wildflower, rock, trail sign',
    guidance: 'Include a landmark and two views of each patch. Never use suggestions to decide what to eat.',
  },
  {
    view: 'Close-ups', id: 'cooking', label: 'Cooking',
    focusLabels: ['kitchen knife', 'cutting board'],
    prompt: 'cutting board, kitchen knife, bowl, pot, frying pan, spatula, whisk, bottle, onion, tomato, egg, bread',
    guidance: 'Capture the counter first, then each step with your hands clear of the ingredients.',
  },
  {
    view: 'Close-ups', id: 'pc-build', label: 'PC build',
    focusLabels: ['motherboard', 'graphics card'],
    prompt: 'motherboard, graphics card, memory module, CPU cooler, power supply, computer case, fan, SSD, cable, screwdriver, screw',
    guidance: 'Show the full board, then the slots and cable connections before closing the case.',
  },
] as const
