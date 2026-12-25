import { test } from 'node:test'
import assert from 'node:assert/strict'
import { companionEdits } from '../../../src/viewer/companion-edits.ts'
import { unsureInAnySighting, viewThingUnsure } from '../../../src/viewer/room-view-model.ts'
import { spatialCommand } from '../../../src/viewer/spatial-command.ts'

test('only explicit bounded dimensions are interpreted as transforms', () => {
  assert.deepEqual(spatialCommand('move desk 35 cm down')?.edit, { op:'move', axis:'y', delta:-35 * .01 })
  assert.deepEqual(spatialCommand('Move this -1.5 m along the z axis')?.edit, { op:'move',axis:'z',delta:-1.5 })
  assert.deepEqual(spatialCommand('Resize desk to 110%')?.edit, { op:'resize',factor:1.1 })
  for (const input of ['move desk 30 cm','move desk 21 m up','move desk -1 m down','move it 0 cm along x',
    'resize desk to 0%','resize this to 900%', 'move desk 1 m x and delete shelf']) assert.equal(spatialCommand(input), null)
})

test('a change in verified placement or number of linked sightings invalidates an edit even at the same log revision', () => {
  for (const invalidate of [{metric:false}, {multi:true}]) {
    const row = { scanId:'one', id:'1', targetId:'desk-id', editScan:'one', editTarget:'desk-id',
      roomId:'2', name:'Desk', room:'Office', linked:true, multi:false, selected:true, metric:true }
    let warning = ''
    const blocked = () => assert.fail('no action allowed')
    const editor = companionEdits({ things:() => [{...row}], busy:() => false, version:() => 'unchanged',
      highlight:blocked, photos:blocked, apply:blocked, rename:blocked, describe:blocked, notify:text => { warning = text } })
    const id = editor.command('Move this 1 m along x')!.actions![0]!.id
    Object.assign(row, invalidate)
    editor.act(id)
    assert.match(warning, /selection or scene changed/)
  }
})

test('a rename to the name a thing already shows is not offered, whatever the case of its first letter', () => {
  const sofa = { scanId:'one', id:'1', targetId:'sofa-id', editScan:'one', editTarget:'sofa-id',
    roomId:'2', name:'Sofa', room:'Living room', linked:false, multi:false, selected:true, metric:true }
  const blocked = () => assert.fail('no action allowed')
  const editor = companionEdits({ things:() => [{...sofa}], busy:() => false, version:() => 'unchanged',
    highlight:blocked, photos:blocked, apply:blocked, rename:blocked, describe:blocked, notify:blocked })
  for (const input of ['rename this to Sofa', 'rename this to sofa', 'rename sofa to “sofa”']) {
    const reply = editor.command(input)!
    assert.equal(reply.answer, 'That object already has this name.', input)
    assert.equal(reply.actions, undefined, input)
  }
  // A name that would show differently is still offered.
  for (const [input, to] of [['rename this to couch', 'couch'], ['rename this to SOFA', 'SOFA']] as const) {
    const reply = editor.command(input)!
    assert.equal(reply.answer, `Sofa · Living room. Review the change to “${to}” before saving.`, input)
    assert.deepEqual(reply.actions?.map(a => a.label), ['Review rename'], input)
  }
})

test('a rename to the name every match already shows is answered without a list to pick from', () => {
  const sofa = { scanId:'one', id:'1', targetId:'sofa-id', editScan:'one', editTarget:'sofa-id',
    roomId:'2', name:'Sofa', room:'Living room', linked:false, multi:false, selected:false, metric:true }
  const things = [sofa, { ...sofa, id:'2', targetId:'sofa-2', editTarget:'sofa-2', roomId:'3', room:'Den' }]
  const blocked = () => assert.fail('no action allowed')
  const editor = companionEdits({ things:() => things.map(t => ({...t})), busy:() => false, version:() => 'unchanged',
    highlight:blocked, photos:blocked, apply:blocked, rename:blocked, describe:blocked, notify:blocked })
  for (const input of ['rename sofa to sofa', 'rename sofa to Sofa']) {
    const reply = editor.command(input)!
    assert.equal(reply.answer, 'Those objects already have this name.', input)
    assert.equal(reply.actions, undefined, input)
  }
})

test('a rename picked from several matches is not reviewed when that thing already shows the name', async () => {
  const sofa = { scanId:'one', id:'1', targetId:'sofa-id', editScan:'one', editTarget:'sofa-id',
    roomId:'2', name:'Sofa', room:'Living room', linked:false, multi:false, selected:false, metric:true }
  const things = [sofa, { ...sofa, id:'2', targetId:'sofa-2', editTarget:'sofa-2', roomId:'3', name:'SOFA', room:'Den' }]
  const said: string[] = []
  const highlighted: string[] = []
  const blocked = () => assert.fail('no action allowed')
  const editor = companionEdits({ things:() => things.map(t => ({...t})), busy:() => false, version:() => 'unchanged',
    highlight:item => { highlighted.push(item.id); return true }, photos:blocked, apply:blocked, rename:blocked, describe:blocked,
    notify:text => { said.push(text) } })
  const reply = editor.command('rename sofa to sofa')!
  assert.equal(reply.answer, 'Which object do you mean? Review the change to “sofa” before saving.')
  assert.deepEqual(reply.actions?.map(a => a.label), ['1. Sofa · Living room', '2. SOFA · Den'])
  editor.act(reply.actions![0]!.id)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(highlighted, ['1'])
  assert.deepEqual(said, ['That object already has this name.'])
})

test('a rename to the name an unsure thing shows is still offered, so saving it confirms the thing', async () => {
  const sofa = { scanId:'one', id:'1', targetId:'sofa-id', editScan:'one', editTarget:'sofa-id',
    roomId:'2', name:'Sofa', room:'Living room', linked:false, multi:false, selected:true, metric:true, unsure:true }
  const blocked = () => assert.fail('no action allowed')
  const editor = companionEdits({ things:() => [{...sofa}], busy:() => false, version:() => 'unchanged',
    highlight:blocked, photos:blocked, apply:blocked, rename:blocked, describe:blocked, notify:blocked })
  for (const [input, to] of [['rename this to sofa', 'sofa'], ['rename this to Sofa', 'Sofa']] as const) {
    const reply = editor.command(input)!
    assert.equal(reply.answer, `Sofa · Living room. Review the change to “${to}” before saving.`, input)
    assert.deepEqual(reply.actions?.map(a => a.label), ['Review rename'], input)
  }

  // With several matches, one of them unsure, the list is offered and a pick of the unsure one goes on to the review.
  const things = [{ ...sofa, selected:false },
    { ...sofa, id:'2', targetId:'sofa-2', editTarget:'sofa-2', roomId:'3', room:'Den', selected:false, unsure:false }]
  const said: string[] = []
  // The scene changes once the pick is shown, so the review stops at its next check instead of opening the sheet.
  let changed = false
  const list = companionEdits({ things:() => things.map(t => ({...t})), busy:() => false, version:() => changed ? null : 'unchanged',
    highlight:() => { changed = true; return true }, photos:blocked, apply:blocked, rename:blocked, describe:blocked,
    notify:text => { said.push(text) } })
  const reply = list.command('rename sofa to sofa')!
  assert.equal(reply.answer, 'Which object do you mean? Review the change to “sofa” before saving.')
  assert.deepEqual(reply.actions?.map(a => a.label), ['1. Sofa · Living room', '2. Sofa · Den'])
  list.act(reply.actions![0]!.id)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(said, ['The selection or scene changed. Ask again to review the current object.'])
})

test('a thing named since its rename was offered makes the offer stale, so the review does not open on the name it shows', () => {
  const sofa = { scanId:'one', id:'1', targetId:'sofa-id', editScan:'one', editTarget:'sofa-id',
    roomId:'2', name:'Sofa', room:'Living room', linked:false, multi:false, selected:true, metric:true, unsure:true }
  const said: string[] = []
  const blocked = () => assert.fail('no action allowed')
  const editor = companionEdits({ things:() => [{...sofa}], busy:() => false, version:() => 'unchanged',
    highlight:blocked, photos:blocked, apply:blocked, rename:blocked, describe:blocked, notify:text => { said.push(text) } })
  const reply = editor.command('rename this to sofa')!
  assert.deepEqual(reply.actions?.map(a => a.label), ['Review rename'])
  sofa.unsure = false
  editor.act(reply.actions![0]!.id)
  assert.deepEqual(said, ['The selection or scene changed. Ask again to review the current object.'])
})

test('a Thing the app is sure of in its newest scan but not in an older one is still offered a rename to the name it shows', () => {
  // The Things list goes by the newest sighting. The older scan's chip goes by its own and says “Sofa?”.
  const sightings = [{ scanId:'older', confidence:0.4 }, { scanId:'newer', confidence:0.9 }]
  assert.equal(viewThingUnsure({ confidence:0.9, named:false, byHand:false }), false, 'the Things list is sure')
  const unsure = unsureInAnySighting(sightings, { named:false, byHand:false })
  assert.equal(unsure, true)
  assert.equal(unsureInAnySighting(sightings, { named:true, byHand:false }), false, 'once named it is sure in every scan')
  assert.equal(unsureInAnySighting([{ confidence:0.9 }, { confidence:null }], { named:false, byHand:false }), false, 'no score is not unsure')
  const sofa = { scanId:'newer', id:'1', targetId:'sofa-id', editScan:'older', editTarget:'sofa-old', roomId:'2', name:'Sofa',
    room:'Living room', linked:true, multi:true, selected:true, metric:true, unsure }
  const blocked = () => assert.fail('no action allowed')
  const editor = companionEdits({ things:() => [{...sofa}], busy:() => false, version:() => 'unchanged',
    highlight:blocked, photos:blocked, apply:blocked, rename:blocked, describe:blocked, notify:blocked })
  const reply = editor.command('rename this to sofa')!
  assert.equal(reply.answer, 'Sofa · Living room. Review the change to “sofa” before saving.')
  assert.deepEqual(reply.actions?.map(a => a.label), ['Review rename'])
})
