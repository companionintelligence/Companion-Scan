/**
 * Object facts: the vision model's words into Companion Memory's names and units, measured boxes, merge
 * precedence (a person over a measurement over the model), a person's edits, and the Memory wire names.
 *
 * Run: npm run test:object-facts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyFactsPatch, cleanFactsPatch, factsFromBox, factsToMemoryProperties, factSourcesToMemory, formatDimensions,
  formatFactsSummary, formatLength, formatMass, isFactsEmpty, mergeFacts, normalizeColorHex, normalizeComposition,
  normalizeCondition, normalizeFacts, normalizeWordList, parseDimensions, parseLengthMm, parseMassG, parseMoney,
  parseVolumeMl, sourcesFor,
} from '../../../src/shared/object-facts.ts'

test('a reply in ThingVisionListener shape becomes canonical facts', () => {
  const { facts, problems } = normalizeFacts({
    name: '  Grey   fabric sofa ',
    category: 'Furniture',
    brand: 'unknown',
    condition: 'like new',
    colors: 'grey and black',
    materials: ['Fabric', 'wood', 'fabric'],
    dimensions: 'about 200 x 90 x 85 cm',
    mass: '~35 kg',
    estimatedValue: '$400',
  })
  assert.deepEqual(problems, [])
  assert.equal(facts.name, 'Grey fabric sofa')
  assert.equal(facts.category, 'furniture')
  assert.equal(facts.brand, undefined, 'an "unknown" brand is no brand')
  assert.equal(facts.condition, 'like_new')
  assert.deepEqual(facts.colors, ['grey', 'black'])
  assert.deepEqual(facts.materials, ['fabric', 'wood'])
  assert.equal(facts.lengthMm, 2000)
  assert.equal(facts.widthMm, 900)
  assert.equal(facts.heightMm, 850)
  assert.equal(facts.massG, 35000)
  assert.equal(facts.estimatedValue, 400)
  assert.equal(facts.currency, 'USD')
})

test('measurements from the model need a unit, and a bad one is named, not guessed', () => {
  const { facts, problems } = normalizeFacts({ dimensions: '200 x 90 x 85', mass: '35', volume: 'lots' })
  assert.equal(facts.lengthMm, undefined)
  assert.equal(facts.massG, undefined)
  assert.equal(facts.volumeMl, undefined)
  assert.equal(problems.length, 3)
})

test('lengths, masses and capacities in mixed units', () => {
  assert.equal(parseLengthMm('90 cm'), 900)
  assert.equal(parseLengthMm('1.2 m'), 1200)
  assert.equal(parseLengthMm('5 ft 11 in'), 1803.4)
  assert.equal(parseLengthMm('3"'), 76.2)
  assert.equal(parseLengthMm('12'), undefined)
  assert.equal(parseLengthMm('12', false), 12)
  assert.equal(parseLengthMm('-4 cm'), undefined)
  assert.equal(parseMassG('1 kg 250 g'), 1250)
  assert.equal(parseMassG('2 lbs'), 907.185)
  assert.equal(parseMassG('1,5 kg'), 1500, 'a decimal comma')
  assert.equal(parseMassG('1,200 g'), 1200, 'a thousands comma')
  assert.equal(parseVolumeMl('1.5 l'), 1500)
  assert.equal(parseVolumeMl('16 fl oz'), 473.176)
  assert.equal(parseVolumeMl('3 gallons'), 11356.235)
})

test('dimensions map L x W x H by position, with a trailing unit for unitless terms', () => {
  assert.deepEqual(parseDimensions('45 x 40 x 90 cm'), { lengthMm: 450, widthMm: 400, heightMm: 900 })
  assert.deepEqual(parseDimensions('45cm × 40cm × 90cm'), { lengthMm: 450, widthMm: 400, heightMm: 900 })
  assert.deepEqual(parseDimensions('2 by 1 m'), { lengthMm: 2000, widthMm: 1000 })
  assert.deepEqual(parseDimensions('30 in'), { lengthMm: 762 })
  assert.deepEqual(parseDimensions('45 x 40 x 90'), {}, 'no unit anywhere')
  assert.deepEqual(parseDimensions('1 x 2 x 3 x 4 m'), {}, 'more than three terms')
})

test('word lists, colours, conditions, money and composition', () => {
  assert.deepEqual(normalizeWordList('Red; white / BLUE'), ['red', 'white', 'blue'])
  assert.equal(normalizeWordList(['', 'none']), undefined)
  assert.equal(normalizeWordList(Array.from({ length: 20 }, (_, i) => `c${i}`))?.length, 12)
  assert.equal(normalizeColorHex('#ABC'), '#aabbcc')
  assert.equal(normalizeColorHex('a1b2c3'), '#a1b2c3')
  assert.equal(normalizeColorHex('grey'), undefined)
  assert.equal(normalizeCondition('Like-New'), 'like_new')
  assert.equal(normalizeCondition('damaged'), 'poor')
  assert.equal(normalizeCondition('vintage'), undefined)
  assert.deepEqual(parseMoney('40 EUR'), { value: 40, currency: 'EUR' })
  assert.deepEqual(parseMoney(12.5), { value: 12.5 })
  assert.equal(parseMoney('-3'), undefined)
  assert.deepEqual(normalizeComposition('80% wood, 20% metal'), { wood: 0.8, metal: 0.2 })
  assert.deepEqual(normalizeComposition('wood 70%, steel 30%'), { wood: 0.7, steel: 0.3 })
  assert.deepEqual(normalizeComposition({ Cotton: 60, polyester: 40 }), { cotton: 0.6, polyester: 0.4 })
  assert.deepEqual(normalizeComposition({ wood: 0.5 }), { wood: 0.5 })
  assert.equal(normalizeComposition({ wood: 0.8, metal: 0.4 }), undefined, 'more than the whole')
})

test('composition keys join the materials, as Memory does', () => {
  const { facts } = normalizeFacts({ materials: 'leather', composition: '70% steel, 30% leather' })
  assert.deepEqual(facts.materials, ['leather', 'steel'])
  assert.deepEqual(facts.composition, { steel: 0.7, leather: 0.3 })
})

test('a measured box gives length (longer horizontal), width and height in whole mm', () => {
  assert.deepEqual(factsFromBox({ x: 0.6, y: 0.75, z: 1.6 }), { lengthMm: 1600, widthMm: 600, heightMm: 750 })
  assert.deepEqual(factsFromBox({ x: 0, y: 0.75, z: 1.2 }), { lengthMm: 1200, heightMm: 750 })
})

test('merge: a person beats a measurement beats the model, and same rank keeps the old value unless told', () => {
  const vision = { facts: { name: 'sofa', lengthMm: 1900, colors: ['grey'] }, sources: sourcesFor({ name: 'sofa', lengthMm: 1900, colors: ['grey'] }, 'vision') }
  const measured = { facts: { lengthMm: 2010, widthMm: 880 }, sources: sourcesFor({ lengthMm: 2010, widthMm: 880 }, 'measured') }
  const a = mergeFacts(vision, measured)
  assert.equal(a.facts.lengthMm, 2010)
  assert.equal(a.sources.lengthMm, 'measured')
  assert.equal(a.facts.name, 'sofa')
  const laterVision = { facts: { lengthMm: 1500, name: 'couch', colors: ['blue'] }, sources: sourcesFor({ lengthMm: 1500, name: 'couch', colors: ['blue'] }, 'vision') }
  const b = mergeFacts(a, laterVision)
  assert.equal(b.facts.lengthMm, 2010, 'the model never replaces a measurement')
  assert.equal(b.facts.name, 'sofa', 'same rank keeps the old value by default')
  const c = mergeFacts(a, laterVision, true)
  assert.equal(c.facts.name, 'couch', 'same rank is replaced when asked (a more confident capture)')
  const edited = applyFactsPatch(c, { name: 'Living-room sofa', colors: null })
  assert.equal(edited.sources.name, 'user')
  assert.equal(edited.facts.colors, undefined)
  const d = mergeFacts(edited, { facts: { name: 'sofa', massG: 40000 }, sources: { name: 'measured', massG: 'vision' } }, true)
  assert.equal(d.facts.name, 'Living-room sofa', 'nothing but a person replaces a person')
  assert.equal(d.facts.massG, 40000, 'an empty field still fills')
  assert.notEqual(a.facts, vision.facts, 'merge returns new objects')
})

test('a person\'s edit is validated the same way on both sides', () => {
  assert.deepEqual(cleanFactsPatch({ name: ' Desk ', lengthMm: 1200.4567, colors: ['White'], bogus: 1 }), {
    patch: { name: 'Desk', lengthMm: 1200.457, colors: ['white'] },
  })
  assert.deepEqual(cleanFactsPatch({ massG: null, condition: 'good' }), { patch: { massG: null, condition: 'good' } })
  assert.match(cleanFactsPatch({ lengthMm: -1 }).problem ?? '', /lengthMm/)
  assert.match(cleanFactsPatch({ condition: 'shiny' }).problem ?? '', /condition/)
  assert.match(cleanFactsPatch({ colorHex: 'blue' }).problem ?? '', /colorHex/)
  assert.match(cleanFactsPatch({ composition: { wood: 2 } }).problem ?? '', /composition/)
  assert.match(cleanFactsPatch([1]).problem ?? '', /object/)
  assert.deepEqual(cleanFactsPatch({}), {})
  assert.deepEqual(cleanFactsPatch(undefined), {})
})

test('a person\'s "Unbranded", "N/A" or "Unknown" is an answer and is kept', () => {
  assert.deepEqual(cleanFactsPatch({ brand: 'Unbranded', model: 'N/A', name: 'Unknown', category: 'Generic' }), {
    patch: { brand: 'Unbranded', model: 'N/A', name: 'Unknown', category: 'generic' },
  })
  assert.match(cleanFactsPatch({ name: '   ' }).problem ?? '', /name/)
  // The model's same words still mean "it did not know".
  assert.equal(normalizeFacts({ brand: 'Unbranded', model: 'N/A' }).facts.brand, undefined)
})

test('object keys that reach Object.prototype are never a material or a condition', () => {
  assert.equal(normalizeComposition({ constructor: 0.5 }), undefined)
  assert.equal(normalizeComposition({ ['__proto__']: 0.5 }), undefined)
  assert.equal(normalizeComposition('50% constructor'), undefined)
  assert.match(cleanFactsPatch({ composition: { constructor: 0.5 } }).problem ?? '', /composition/)
  assert.equal(normalizeCondition('constructor'), undefined)
  assert.equal(normalizeCondition('toString'), undefined)
  assert.deepEqual(normalizeComposition({ wood: 0.3, Wood: 0.2 }), { wood: 0.5 }, 'keys that fold together add up')
})

test('the Memory wire uses ci.objects column names', () => {
  const facts = { name: 'Lamp', colorHex: '#000000', lengthMm: 250, massG: 1200, estimatedValue: 40, currency: 'USD' }
  assert.deepEqual(factsToMemoryProperties(facts), {
    name: 'Lamp', color_hex: '#000000', length_mm: 250, mass_g: 1200, current_value: 40, currency: 'USD',
  })
  assert.deepEqual(factSourcesToMemory({ name: 'user', lengthMm: 'measured' }), { name: 'user', length_mm: 'measured' })
  assert.equal(isFactsEmpty({}), true)
  assert.equal(isFactsEmpty({ name: 'x' }), false)
})

test('display text', () => {
  assert.equal(formatLength(450), '45 cm')
  assert.equal(formatLength(1250), '1.25 m')
  assert.equal(formatLength(762, 'imperial'), '30 in')
  assert.equal(formatMass(35000), '35 kg')
  assert.equal(formatMass(450), '450 g')
  assert.equal(formatDimensions({ lengthMm: 2000, widthMm: 900, heightMm: 850 }), '2 × 0.9 × 0.85 m')
  assert.equal(formatDimensions({ lengthMm: 450, widthMm: 400, heightMm: 900 }), '45 × 40 × 90 cm')
  assert.equal(formatFactsSummary({ lengthMm: 450, widthMm: 400, heightMm: 900, massG: 4000, colors: ['oak'], materials: ['wood'] }),
    '45 × 40 × 90 cm · 4 kg · oak · wood')
  assert.equal(formatFactsSummary(undefined), '')
})
