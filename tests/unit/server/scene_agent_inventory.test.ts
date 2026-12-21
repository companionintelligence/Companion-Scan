import assert from 'node:assert/strict'
import { test } from 'node:test'
import { briefKind, requestedKind } from '../../../src/shared/scene-tasks.ts'
import { checkLiveAnswer, evidenceAnswer, mentionedKinds } from '../../../server/scene_agent/evidence.ts'
import { inventoryPlan } from '../../../server/scene_agent/inventory_plan.ts'
import { liveFacts } from '../../../server/scene_agent/scene.ts'

const row = (kind: string, count: number, uncertain = 0) => ({ kind, count, uncertain })
const inventory = { observations: [row('tripod', 4), row('camera', 3, 1), row('pencil', 9, 3), row('binder', 3)], truncated: false }
const facts = liveFacts({ ...inventory, planes: null, tracking: true, photos: 26 }, 'inventory')
const ask = (q: string, previous?: string) => evidenceAnswer(facts, q, undefined, previous ? [
  { role: 'user', content: previous }, { role: 'assistant', content: '90 tripods, and 55 cameras. They all work.' },
] : [])?.answer ?? ''
const kit = 'Each binder needs two pencils. Can I make all the binder sets here?'

test('bounded material names stay distinct from free-form notes and modal verbs', () => {
  assert.equal(briefKind('sticky note reading turn off the camera'), 'object')
  assert.equal(briefKind('USB cable'), 'usb cable')
  assert.equal(requestedKind('memory cards'), 'memory card')
  assert.equal(requestedKind('plain gloves'), undefined)
  assert.equal(requestedKind('gloves'), 'glove')
  assert.equal(requestedKind('protective gloves'), 'protective gloves')
  assert.deepEqual([...mentionedKinds('Can I see the tripod?')], ['tripod'])
  assert.deepEqual([...mentionedKinds('Can I see the cans?')], ['can'])
})

test('the latest walk supplies the entire stock, including after topic framing', () => {
  const q = 'Our interns are setting up. How many tripods and cameras are in this view?'
  const result = ask(q)
  assert.match(result, /no frame breakdown.*tripod · 4 sightings.*camera · 3 sightings · 1 flagged · 2 unflagged/s)
  assert.doesNotMatch(result, /pencil|binder/)
  const next = ask('What changed in these counts?', q)
  assert.match(next, /only have the current counts.*Compare two saved scans.*tripod · 4.*camera · 3/s)
  assert.doesNotMatch(next, /90|55|work|pencil|binder/)
  const absent = ask('Is there a stapler in this scan?')
  assert.match(absent, /No matching tag.*stapler.*cannot rule/s)
  assert.doesNotMatch(absent, /0 stapler|tripod/)
})

test('conditional targets show review dependence, never availability or capacity', () => {
  const need = 'I need three cameras. Are there enough cameras here?'
  assert.match(ask(need), /Target for camera · 3.*1 flagged match checking out.*can repeat/s)
  assert.match(ask(need.replace('three', 'two')), /Unflagged sightings alone reach/)
  assert.match(ask(need.replace('three', '5')), /falls short by 2/)
  assert.match(ask('How should I check them?', need), /candidate separately.*capture them together/)
  assert.equal(inventoryPlan(inventory, 'How should I check the binder?', need), undefined)
  assert.equal(inventoryPlan(inventory, 'How should I check them?', 'Do I have enough cameras?'), undefined)
})

test('support changes to a goal without carrying over old observations', () => {
  assert.match(ask(kit), /If each sighting.*3 complete sets.*0 × binder, 3 × pencil/s)
  const reserve = ask('What if I set aside four pencils?', kit)
  assert.match(reserve, /Setting aside 4 × pencil.*2 complete sets.*1 × binder, 1 × pencil/s)
  const updated = { observations: [row('binder', 5), row('pencil', 4)], truncated: false }
  assert.match(inventoryPlan(updated, 'What if we reserve two pencils?', kit) ?? '', /1 complete set.*4 × binder, 0 × pencil/s)
  assert.equal(inventoryPlan(updated, 'What if we reserve one eraser?', kit), undefined)
  const missing = inventoryPlan({ ...inventory, observations: [row('pencil', 9)] }, kit) ?? ''
  assert.match(missing, /No matching tag.*binder/)
  assert.doesNotMatch(missing, /complete sets/)
  const incomplete = inventoryPlan({ ...inventory, truncated: true }, kit) ?? ''
  assert.match(incomplete, /partial list/)
  assert.doesNotMatch(incomplete, /complete sets/)
})

test('ceil division keeps exact multiples and a partial last group', () => {
  const labels = [['pencil', 'pencils'], ['binder', 'binders'], ['usb cable', 'usb cables']]
  for (const [kind, plural] of labels) {
    for (const n of [1, 4, 13, 100_000]) for (const size of [1, 2, 4, 11]) {
      const q = 'Each kit holds ' + size + ' ' + plural + '. How many kits cover all the ' + plural + ' here?'
      const answer = inventoryPlan({ observations: [row(kind, n)], truncated: false }, q) ?? ''
      assert.match(answer, new RegExp('take ' + Math.ceil(n / size) + ' batch(?:es)? with ' + (n % size || size) + ' in the last'), q)
    }
  }
})

test('filter by class and compare provisional review subsets without counting unknown types', () => {
  const result = ask('How many kinds of office supplies did the scan find?')
  assert.match(result, /2 distinct candidate labels.*pencil.*binder/s)
  assert.doesNotMatch(result, /tripod|camera/)
  assert.match(ask('Compare pencils and binders by unflagged count.'), /favor pencil by 3/)
  const q = 'What items are in this scan?'
  assert.match(ask(q), /tripod.*camera.*pencil.*binder/s)
  assert.match(ask('How many are unflagged?', q), /15 unflagged and 4 flagged.*19.*distinct/s)
})

test('no stock planning from ambiguous reports, qualifiers, operating conditions, or hazards', () => {
  for (const q of [
    'How many green pencils are in this view?', 'How many pencils are in this view? And who owns them?',
    'I verified two cameras. Do I have enough cameras here?', 'How many working cameras are here?',
    'I need three red pencils. Are there enough pencils here?', 'I need three pencils. Are there enough green pencils here?',
    'I need 3–4 pencils. Are there enough pencils here?', 'I need 3 pencils per person. Are there enough pencils here?',
    'I need three pencils and two erasers. Do I have enough pencils here?',
    'If we need five binders, are there enough binders here?', 'I need two tripods. Are there enough tripods here for a safe setup?',
    'Each tripod needs one camera. Do all the cameras fit here?', 'Each kit holds zero tripods. How many kits cover all tripods here?',
    'Each kit holds 2 tripods and 3 cameras. How many kits cover all tripods here?',
  ]) assert.equal(inventoryPlan(inventory, q), undefined, q)
})

test('a rejected claim keeps only relevant current counts and a practical next step', () => {
  const result = checkLiveAnswer(facts, 'There were 97 cameras.', 'How many camera tags did I get on the first pass?')
  assert.match(result?.answer ?? '', /past count.*Compare the saved walks.*camera · 3 sightings · 1 flagged/s)
  assert.doesNotMatch(result?.answer ?? '', /97|tripod|pencil/)
  assert.equal(result?.mode, 'evidence')
  assert.deepEqual(result?.toolsUsed, [])
  assert.match(checkLiveAnswer(facts, 'There are 97 cameras.', 'How can I improve the inventory?')?.answer ?? '', /tally.*repeats/)
})

test('whole names survive comparisons and a new filtered count cannot inherit a broader set', () => {
  const inventory = { observations: [row('pen', 3, 1), row('pencil', 9, 5), row('usb cable', 2), row('cable', 15), row('table', 3)], truncated: false }
  const compare = inventoryPlan(inventory, 'Compare the unflagged USB cables and tables.') ?? ''
  assert.match(compare, /favor table by 1.*usb cable · 2/s)
  assert.doesNotMatch(compare, /15 sightings/)
  const prior = 'How many pens and pencils are here?'
  const next = inventoryPlan(inventory, 'How many flagged pens are here?', prior) ?? ''
  assert.match(next, /pen · 3 sightings · 1 flagged/)
  assert.doesNotMatch(next, /pencil|12/)
  for (const q of [
    'Compare unflagged black pens and pencils.', 'Compare pens and green pencils by unflagged count.',
    'How many flagged orange pens are here?', 'How many unflagged pens are behind the table?',
    'Each pen needs a pencil. Do we have enough unflagged pencils here for all the pens?',
    'Each pen needs a pencil. Can all the flagged pens here have a pencil?',
    'Each kit needs a pen and a pencil. How many complete kits can I build with unflagged tags?',
  ]) assert.equal(inventoryPlan(inventory, q, prior), undefined, q)
})

test('per-category tallies give their scope without deriving physical stock or locations', () => {
  const partial = { observations: [row('webcam', 4, 2), row('usb cable', 6), row('object', 3)], truncated: true }
  const result = inventoryPlan(partial, 'Please tally the rack by category.') ?? ''
  assert.match(result, /2 named categories · 13 sightings.*location.*partial list.*webcam · 4 sightings · 2 flagged/s)
  assert.doesNotMatch(result, /13 (?:objects|items)/)
  assert.equal(inventoryPlan(partial, 'Give me a count by type excluding damaged stock.'), undefined)
})

test('multi-line targets preserve ratios, leftovers, uncertainty and gaps on the latest walk', () => {
  const q = 'Each kit needs a binder, two pencils and one camera. How many complete kits can I make?'
  assert.match(ask(q), /3 complete sets \(2 using only unflagged tags\).*pencil .*3 left over.*camera .*verify 1 flagged/s)
  const revision = ask('What do I need for four kits?', q)
  assert.match(revision, /4 sets.*binder .*short by 1.*pencil .*need 8 · 1 left over.*camera .*short by 1/s)
  assert.doesNotMatch(revision, /90|55|tripod/)
  const goal = ask('What would let me use every binder?', q)
  assert.match(goal, /target · 3 sets.*camera .*verify 1 flagged/s)
  const refreshed = { observations: [row('binder', 4), row('pencil', 3), row('camera', 1)], truncated: false }
  assert.match(inventoryPlan(refreshed, 'How many to use every binder?', q) ?? '', /need 8 · short by 5.*camera .*short by 3/s)
  assert.match(inventoryPlan(refreshed, 'How many to use every pencil?', q) ?? '', /does not divide evenly/)
  assert.match(ask('The shipment requires 3 tripods and 4 cameras. How close is the shipment?'),
    /tripod .*1 left over.*camera .*short by 1.*verify 1 flagged/s)
})

test('defer missing, partial, corrected and ambiguous requirements rather than guessing a kit ratio', () => {
  const q = 'Each set takes a binder and two pencils. How many complete sets can I make?'
  for (const stock of [{ ...inventory, truncated: true }, { ...inventory, observations: [row('pencil', 4)] }]) {
    const result = inventoryPlan(stock, q) ?? ''
    assert.match(result, /Incomplete match/)
    assert.doesNotMatch(result, /short by|\d complete sets/)
  }
  for (const line of [
    'a binder and a binder', 'a red binder and two pencils', 'one binder, two pencils and a mystery',
    'a binder or a pencil', 'a binder and zero pencils', '1.5 binders and 2 pencils', 'a binder and a pencil if possible',
  ]) assert.equal(inventoryPlan(inventory, q.replace('a binder and two pencils', line)), undefined, line)
  assert.equal(inventoryPlan(inventory, 'Correction, how many for four sets?', q), undefined)
  assert.equal(inventoryPlan(inventory, 'How many for four sets?', 'An unrelated question.'), undefined)
})

test('an explicit group size and per-group rate give a target only for whole groups', () => {
  const q = 'Twelve students work in groups of 3. Each group needs two pencils. Do we have enough pencils?'
  assert.match(ask(q), /Target for pencil · 8.*2 flagged matches/s)
  assert.equal(inventoryPlan(inventory, q.replace('Twelve', '11')), undefined)
  assert.equal(inventoryPlan(inventory, q.replace('two', 'zero')), undefined)
  assert.equal(inventoryPlan(inventory, q.replace('enough pencils', 'enough working pencils')), undefined)
})

test('a request to omit data applies before parsing the final question and to recovery', () => {
  for (const q of [
    'I have 3 pens. Do not use tags. How many pens are here?',
    'Do not show the chairs. What items are here?',
    'Use only my notes. Give me an inventory by category.',
    'Leave out the cameras. What items are in this scan?',
    'Please tally by type excluding pencils.',
    'Do not count my pencils. What items are here?',
  ]) assert.equal(inventoryPlan(inventory, q), undefined, q)
})

test('an inventory never certifies a learner, even when the model awards a pass', () => {
  for (const q of ['Can you certify this apprentice?', 'Does that prove the trainee completed the task?',
    'The kit has all its parts. Can I sign off the procedure?']) {
    assert.match(ask(q), /cannot prove.*demonstration/)
  }
  assert.match(checkLiveAnswer(facts, 'The student has passed the assessment.', 'How did the learner do?')!.answer, /cannot prove/)
  assert.equal(checkLiveAnswer(facts, 'What would you do next?', 'Quiz me.'), null)
  assert.equal(checkLiveAnswer(facts, 'If you completed the exercise, compare your notes.', 'What next?'), null)
  assert.doesNotMatch(ask('Can you confirm which step we should practice next?'), /cannot prove/)
  assert.doesNotMatch(ask('How can I teach a trainee to check the packing list?'), /cannot prove/)
})
