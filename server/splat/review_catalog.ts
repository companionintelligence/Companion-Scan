// Editorial references only. No fetched instructions, executable skills,
// licenses, model weights or third-party code are included in this catalog.
export const topics = [
  'agent', 'colmap', 'discovery', 'dynamic', 'editing', 'feed-forward', 'geometry',
  'inspection', 'language', 'rendering', 'segmentation', 'training',
] as const
type Topic = typeof topics[number]
type Reference = {
  id: string
  name: string
  kind: 'paper' | 'project'
  tags: Topic[]
  url: string
  experiment: string
}

const references: Reference[] = [
  {
    id:'gaussian-skills', name:'Awesome Gaussian Skills', kind:'project', tags:['agent','discovery','inspection'],
    url:'https://github.com/jaccen/Awesome-Gaussian-Skills',
    experiment:'Compare centre queries against rendered depth before showing an agent a selection as visible.',
  },
  {
    id:'lichtfeld-feedforward', name:'FeedForward for LichtFeld Studio', kind:'project', tags:['colmap','feed-forward','geometry'],
    url:'https://github.com/Draftmode25/FeedForward-for-LichtFeld-Studio',
    experiment:'Round trip cameras and seed points through COLMAP. Verify pose convention, intrinsics and independent scale anchors.',
  },
  {
    id:'vggt', name:'VGGT', kind:'paper', tags:['feed-forward','geometry'],
    url:'https://arxiv.org/abs/2503.11651',
    experiment:'Score camera predictions and depth on held-out return views with the same alignment as the stereo baseline.',
  },
  {
    id:'3dgs', name:'3D Gaussian Splatting', kind:'paper', tags:['training','rendering'],
    url:'https://arxiv.org/abs/2308.04079',
    experiment:'Fix input poses and images and record training time, centre count and novel-view image error.',
  },
  {
    id:'gsplat', name:'gsplat', kind:'project', tags:['training','rendering'],
    url:'https://github.com/nerfstudio-project/gsplat',
    experiment:'Measure GPU memory and training throughput at matched output resolution and Gaussian budget.',
  },
  {
    id:'supersplat', name:'SuperSplat', kind:'project', tags:['inspection','editing'],
    url:'https://github.com/playcanvas/supersplat',
    experiment:'Open a disposable PLY copy and visually check cropped bounds and distant outliers.',
  },
  {
    id:'mip-splatting', name:'Mip-Splatting', kind:'paper', tags:['rendering'],
    url:'https://arxiv.org/abs/2311.16493',
    experiment:'Compare aliasing on thin edges and vegetation during a fixed camera zoom.',
  },
  {
    id:'gaussian-grouping', name:'Gaussian Grouping', kind:'paper', tags:['segmentation','editing'],
    url:'https://arxiv.org/abs/2312.00732',
    experiment:'Measure mask consistency across views, especially two similar objects at different depths.',
  },
  {
    id:'lang-splat', name:'LangSplat', kind:'paper', tags:['language','segmentation','agent'],
    url:'https://arxiv.org/abs/2312.16084',
    experiment:'Check language queries against labeled regions. Include absent objects and report false selections.',
  },
  {
    id:'2dgs', name:'2D Gaussian Splatting', kind:'paper', tags:['geometry','rendering'],
    url:'https://arxiv.org/abs/2403.17888',
    experiment:'Compare depth discontinuities and fitted floor and wall planes against held-out measurements.',
  },
  {
    id:'4dgs', name:'4D Gaussian Splatting', kind:'paper', tags:['dynamic','rendering'],
    url:'https://arxiv.org/abs/2310.08528',
    experiment:'Test moving subjects and a static control on a time-indexed sequence with known poses.',
  },
]

export function findReferences(query = '', tags: Topic[] = [], limit = 8) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const matches = references.filter(r => {
    const text = [r.id, r.name, ...r.tags, r.experiment].join(' ').toLowerCase()
    return tags.every(t => r.tags.includes(t)) && terms.every(t => text.includes(t))
  })
  return { topics, count:matches.length, results:matches.slice(0,limit),
    note:'Curated references and suggested experiments. No benchmark, installation or license clearance is implied.' }
}
