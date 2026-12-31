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

test('with no Hub, how many, is there, where is and what is here are answered from the labels in view', () => {
  const thing = (id: string, name: string, room: string, unsure = false) => ({ scanId:'one', id, targetId:id, editScan:'one', editTarget:id,
    roomId:room, name, room, linked:false, multi:false, selected:false, metric:true, unsure })
  const blocked = () => assert.fail('no action allowed')
  const all = [thing('1', 'Chair', 'Kitchen'), thing('2', 'Office chair', 'Office'), thing('3', 'Chair cushion', 'Office'), thing('4', 'Knife', 'Kitchen', true)]
  const editor = companionEdits({ things:() => all, busy:() => false, version:() => 'unchanged',
    highlight:blocked, photos:blocked, apply:blocked, rename:blocked, describe:blocked, notify:blocked })
  for (const input of ['How many chairs in my house?', 'how many chairs are there', 'Do I have any chairs?', 'Where are the chairs?', 'count the chairs', 'Are there chairs in here?']) {
    const reply = editor.fromLabels(input)
    assert.match(reply?.answer ?? '', /^2 labelled: Chair · Kitchen, Office chair · Office\. This counts the labels/, input)
    assert.equal(reply!.local, true)
    assert.deepEqual(reply!.actions?.map(a => a.label), ['Highlight Chair', 'Highlight Office chair'], input)
  }
  assert.match(editor.fromLabels('Is there a knife?')!.answer, /^1 labelled: Knife \(not sure\) · Kitchen\./)
  all.push(thing('5', 'Lamp', 'Kitchen'), thing('6', 'Lamp', 'Kitchen'), thing('7', 'Lamp', 'Office'))
  assert.match(editor.fromLabels('How many lamps?')!.answer, /^3 labelled: Lamp · Kitchen \(2\), Lamp · Office\./)
  all.length = 4
  // Never a flat no: a label the scan lacks says nothing about the room.
  const none = editor.fromLabels('how many sofas do I have')!
  assert.match(none.answer, /^No sofa is labelled here\. .*A scan can miss a thing/)
  assert.deepEqual(none.actions?.map(a => a.id), ['photos', 'things'])
  assert.match(editor.fromLabels('What is in this room?')!.answer, /^4 things are labelled: Chair, Chair cushion, Knife, Office chair\./)
  for (const input of ['Plan a party', 'Is it safe to move the wardrobe?', 'What should I measure before a remodel?']) assert.equal(editor.fromLabels(input), null, input)
})
