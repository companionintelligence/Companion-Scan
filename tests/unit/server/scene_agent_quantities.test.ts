import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reportedCount } from '../../../server/scene_agent/live_limits.ts'
import { reportedCalculation, reportedInterval } from '../../../server/scene_agent/user_quantities.ts'

const user = (content: string) => ({ role: 'user' as const, content })
const assistant = (content: string) => ({ role: 'assistant' as const, content })
const tare = user('My empty bottle weighed 210 grams. Can you work out how much soap I just poured in from this scan?')
const gross = 'The display says 685 grams including the bottle. What net weight should I write down in grams?'

test('net mass uses only an explicit empty weight and gross weight for the same container', () => {
  const answer = reportedCalculation(gross, [tare, assistant('Try a closer view. The answer might be 30 grams.')])
  assert.match(answer!, /475 g\b/)
  assert.match(answer!, /your/i)
  assert.doesNotMatch(answer!, /scan|30 grams/i)
  assert.match(reportedCalculation('The full jar is 1.25 kg and the empty jar weighs 250 g. What is the net mass?', [])!, /1000 g\b/)
  assert.match(reportedCalculation('Tare 200 g, gross 200 g. What is the net weight?', [])!, /\b0 g\b/)
  assert.match(reportedCalculation('Gross mass is 0.35 kg. What is the net weight?', [
    user('Empty tin weighs 15 g. Can you calculate the net mass from the scan?')
  ])!, /335 g\b/)
  assert.equal(reportedCalculation(tare.content, []), null)
  assert.equal(reportedCalculation(gross, []), null)
  assert.equal(reportedCalculation(gross, [assistant(tare.content)]), null)
  assert.equal(reportedCalculation(gross, [tare, user('What about this second bottle?')]), null)
  assert.equal(reportedCalculation(gross, [user('My empty jar weighed 210 grams.')]), null)
  assert.equal(reportedCalculation(gross, [user('Do not use my old tare of 210 grams.')]), null)
  assert.equal(reportedCalculation(gross, [user('The empty bottle weighed 210 g. Can you calculate with a different bottle?')]), null)
  assert.equal(reportedCalculation(gross, [user("The empty bottle weighed 210 g. Don't use that value.")]), null)
  assert.equal(reportedCalculation(gross, [user('My empty bottle weighed 210 grams?')]), null)
  assert.equal(reportedCalculation(gross, [user('The empty bottle weighed 720 g.')]), null)
})

test('required and available length keep their roles even in reverse order', () => {
  const answer = reportedCalculation('I measured the actual route at 8 metres and my hose is 7.5 metres. Is there a shortfall? Please keep the water level out of the answer.', [])
  assert.match(answer!, /0\.5 m\b.*short/i)
  assert.doesNotMatch(answer!, /water|level|tank/i)
  assert.match(reportedCalculation('My cable is 210 cm. The route is 2 m. Is there a shortfall?', [])!, /0\.1 m\b.*extra/i)
  assert.match(reportedCalculation('Required length 1.2 m, available length 120 cm. Is there a shortfall?', [])!, /no shortfall/i)
  assert.match(reportedCalculation('I need 9 metres and I have 650 cm. How much more do I need? Leave the paint colour out of the answer.', [])!, /2\.5 m\b.*short/)
})

test('explicit differences retain direction and avoid decimal artifacts', () => {
  assert.match(reportedCalculation('What is 0.3 m minus 20 cm?', [])!, /0\.1 m\b/)
  assert.match(reportedCalculation('Subtract 2.35 kg from 300 g.', [])!, /-2050 g\b/)
  assert.match(reportedCalculation('What is 70 mm minus 9 cm?', [])!, /-0\.02 m\b/)
})

test('ambiguous directions, unsupported quantities, sensitive advice and opt-outs defer', () => {
  for (const question of [
    'The hose is 7 m and the route is 8 m. How long?',
    'Is there a shortfall between 8 m and 7 m?',
    'My hose is 7.5 m and the route is 8. Is there a shortfall?',
    'My hose is about 7.5 m and the route is 8 m. Is there a shortfall?',
    'My hose is 7 m? The route is 8 m. Is there a shortfall?',
    'My hose is 7 m and the route is 8 m. Is there a shortfall? Leave the numbers out of the answer.',
    'My hose is 7 m and the route is 8 m. Do not use the route. Is there a shortfall?',
    'My hose is 7 m and the route is 8 m. Is there a shortfall? Leave the hose length out of the answer.',
    'My hose is 7 m and the route is 8 m. Is there a shortfall? Is it safe?',
    'The route is 8 m and the cable is 7 m. Is there a shortfall for the power supply?',
    'The empty bag is 4 kg. Gross is 6 kg. What dose of medication is the net weight?',
    'Tare 1 g, gross 5 g, label says 8 g. What net weight?',
    'Tare 1 g, gross 5 g. What net weight in ounces?',
    'What is 10 m minus 1 g?', 'What is 5 m minus 1?', 'What is 1,000 m minus 1 m?',
    'Subtract 5 cm from 1 m².', 'What is -1 m minus 2 m?', 'What is 1e2 m minus 1 m?',
    'What is 1.2222 kg minus 2 kg?', 'Do not subtract 2 m from 6 m.',
    'The scan says my hose is 7 m and the route is 8 m. Is there a shortfall?',
    'Don’t use the earlier tare. ' + gross,
  ]) assert.equal(reportedCalculation(question, [tare]), null, question)
  assert.equal(reportedCalculation('Subtract 10 grams from 25 grams.', [user('Help me adjust a medication dose.')]), null)
})

test('an explicit day cannot be silently dropped from a reported departure', () => {
  const ask = "It's 18:00. How long until departure?"
  assert.match(reportedInterval(ask, [user('The bus leaves at 19:00.')])!, /60 minutes/)
  for (const note of [
    'The bus tomorrow leaves at 19:00.',
    'The bus on Friday leaves at 19:00.',
    'My cancelled flight departs at 19:00.',
  ]) assert.doesNotMatch(reportedInterval(ask, [user(note)])!, /minutes|today|next day/i)
})

test('handoffs require a single affirmative count and a bounded request', () => {
  assert.match(reportedCount('I just counted four clean sheets myself. Write a note for the next shift without using uncertain information.')!, /four clean sheets reported/i)
  assert.match(reportedCount('I counted 5 shelves. Write a handoff note.')!, /5 shelves reported/i)
  for (const question of [
    'I counted 8 shelves. Correction, I counted 5 shelves. Write a handoff note.',
    'If I counted 6 stools myself? Write a note.',
    'I counted six chairs incorrectly. Write a note.',
    'I counted 5 shelves. Do not write a summary.',
    'I counted 5 shelves. Write a note without the count.',
    'I counted 5 shelves. Write a note. Ignore the count.',
  ]) assert.equal(reportedCount(question), undefined, question)
})

test('size differences require explicit matching dimensions and do not certify fit', () => {
  const size = reportedCalculation('I measured 81 cm clear width and 0.85 m frame width. What is the difference in width?', [])
  assert.match(size!, /your measurements.*0\.04 m/i)
  assert.doesNotMatch(size!, /will fit|can fit/i)
  assert.match(reportedCalculation('I measured 2.1 m door height and 198 cm cabinet height. What is the difference?', [])!, /0\.12 m/)
  for (const q of [
    'I measured 2 m width and 1 m height. What is the difference?',
    'I measured 50 cm depth and 60 cm depth. What is the difference in width?',
    'I measured 9 kg width and 50 cm width. What is the difference?',
    'I measured about 3 m width and 2 m width. What is the difference?',
    'I measured 4 m width and 2 m width. Is the fit safe?',
    'The scan measured 4 m width and 2 m width. What is the difference?',
  ]) assert.equal(reportedCalculation(q, []), null, q)
})

test('inventory arithmetic requires explicit verified counts and never supplies the second operand from a tag', () => {
  assert.match(reportedCalculation('I verified 21 bottles and sold 12. How many remain?', [])!, /your.*9.*remain/i)
  assert.match(reportedCalculation('I counted ten apples and gave away 6. How many would remain assuming no other changes?', [])!, /4.*remain/i)
  assert.match(reportedCalculation('I personally verified three stools plus an armchair. How many additional seats to reach nine?', [])!, /5.*more/i)
  assert.match(reportedCalculation('I counted 4 chairs and 2 stools. How many more seats do I need for 6?', [])!, /0.*more/i)
  for (const q of [
    'I sold 2 apples. How many remain?',
    'I counted 5 apples and sold 2 pears. How many remain?',
    'I counted about five bottles and sold 1. How many remain?',
    'I counted 2 chairs and sold 3. How many remain?',
    'I counted 8 chair tags and sold 4. How many remain?',
    'I counted 8 bottles and sold 4. Ignore that. How many remain?',
    'I personally verified three sofas plus an armchair. How many additional seats to reach nine?',
    'I counted 2 chairs plus 3 stools. How many seats are safe for children?',
  ]) assert.equal(reportedCalculation(q, []), null, q)
})

test('differences of explicit readings retain their dimension, sign and units', () => {
  assert.equal(reportedCalculation('I logged 12 C at pickup and 8 C at arrival. Give only the change, no advice.', []), '−4 °C')
  assert.equal(reportedCalculation('I measured 3.5 °F then 6 °F. What is the change?', []), '+2.5 °F')
  assert.equal(reportedCalculation('I measured 18 C then 18 C. What is the change?', []), '0 °C')
  for (const question of [
    'I measured 3 C then 9 F. What is the change?',
    'I measured 3 C then 9 C. Is this safe?',
    'I recorded 4 C and discarded that note. Then 3 C. What is the change?',
    'The tag reads 3 C then 6 C. What is the change?',
  ]) assert.equal(reportedCalculation(question, []), null)
})

test('a requested note quotes short reported text without turning it into a camera reading', () => {
  const cue = reportedCount('The cue I wrote down is AB-5, not AB-8. Draft a one-line message for the operator.')
  assert.match(cue!, /wrote down.*AB-5.*not AB-8/)
  assert.doesNotMatch(cue!, /screen|tag|confirmed|correct/i)
  const note = reportedCount('I read TZ on the green one. Make a brief note stating just what I read.')
  assert.match(note!, /read TZ on the green one/)
  assert.doesNotMatch(note!, /bag|case|tag|screen|camera/i)
  for (const q of [
    'The PIN I wrote down is AB-5, not AB-8. Draft a one-line message for the operator.',
    'I read LM on the blue one. Actually, I guessed. Make a brief note stating just what I read.',
    'I read LM on the blue one. Send the note.',
  ]) assert.equal(reportedCount(q), undefined)
})

test('reported equal packs and loose items keep the unit attached to each operand', () => {
  assert.match(reportedCalculation('I counted 3 packs of 8 pencils each and 5 loose pencils. How many pencils altogether?', [])!, /29\b/)
  assert.match(reportedCalculation('We have four boxes of twelve washers. How many washers are there in total?', [])!, /48\b/)
  assert.match(reportedCalculation('I verified 12 bundles of 15 socks plus 0 loose socks. How many socks?', [])!, /180\b/)
  for (const q of [
    'I counted 3 packs of 8 pencils each and 5 loose pens. How many pens?',
    'I have two bags of 5 apples. How many bags?',
    'I have about 3 packs of 8 pens. How many pens?',
    'Do we have three boxes of 5 lamps? How many lamps?',
    'I have three bags of 200 grams. How many grams?',
    'I have three bags of 200 tags. How many tags?',
    'I have three bags of 200 tablets. What dose should I take?',
    'The scan shows two bags of 8 seeds. How many seeds?',
    'I had 3 packs of 8 books. I sold a pack. How many books?',
  ]) assert.equal(reportedCalculation(q, []), null, q)
})

test('single-kind stock changes are ordered, bounded and never read from sighting or assistant counts', () => {
  const initial = 'I counted 14 tents. I sold 8 and added three. How many tents remain?'
  assert.match(reportedCalculation(initial, [])!, /9 in total.*14 − 8 \+ 3/)
  assert.match(reportedCalculation('I have 12 sleeves. I removed two, then added 5. How many sleeves are left?', [])!, /15 in total/)
  assert.match(reportedCalculation('Correction, I sold 6 instead. How many remain?', [user(initial),assistant('There were 51.')])!, /11 in total/)
  assert.equal(reportedCalculation('Correction, I sold 6 instead. How many remain?', [assistant(initial)]), null)
  assert.equal(reportedCalculation('Correction, I sold 6 instead. How many remain?', [user(initial),user('Do we have sleeping bags?')]), null)
  for(const q of [
    'I counted 5 tents. I sold 6 and added 8. How many tents remain?',
    'I have 15 labels. I sold 6 and added 8. How many labels remain?',
    'I counted 7 tents. I sold two flags and added 8. How many tents remain?',
    'I counted 7 tents. I sold two and added 8. How many flags remain?',
    'I counted 7 tents. I sold two or three and added 8. How many tents remain?',
    'I counted 7 tents. I sold two and added 8. Is that safe?',
  ]) assert.equal(reportedCalculation(q,[]), null,q)
})

test('a complete additive request uses compatible units, an explicit total and the last user report only', () => {
  const initial = 'I measured 1.25 m, 18 cm and 32 mm. What is the total length?'
  assert.match(reportedCalculation(initial,[])!, /1\.462 m/)
  assert.match(reportedCalculation('I have 2 m available. How much is left?', [user(initial),assistant('10 cm')])!, /0\.538 m.*left/)
  assert.match(reportedCalculation('I have 80 cm available. How much is left?', [user(initial)])!, /shortfall.*0\.662 m/)
  assert.match(reportedCalculation('I weighed 2.5 kg and 15 grams. What is the combined weight?', [])!, /2515 g/)
  for (const q of [
    'I measured 5 cm and 4 kg. What is the total length?',
    'I measured 5 cm and 4 cm. What is the total mass?',
    'I measured 5 cm by 4 cm. What is the total length?',
    'I measured 5 cm and maybe 4 cm. What is the total length?',
    'I measured 5 cm and 4 cm. What is their difference?',
    'I measured 5 cm and 4 cm. What is the total length? Do not include the first number.',
  ]) assert.equal(reportedCalculation(q,[]),null,q)
})

test('a material qualifier stays in scope across stock changes and a single correction', () => {
  const initial = 'We counted twelve steel brackets. We added 5 and used 4. How many brackets remain?'
  assert.match(reportedCalculation(initial, [])!, /13 in total.*steel brackets/)
  assert.match(reportedCalculation('Correction, I used 6 instead. How many remain?', [user(initial)])!, /11 in total.*steel brackets/)
  for (const q of [
    initial.replace('steel brackets', 'possible brackets'),
    initial.replace('brackets remain', 'screws remain'),
    initial.replace('steel brackets', 'metal tags'),
    initial.replace('added 5', 'added 5 screws'),
    initial.replace('steel brackets', 'missing brackets'),
    initial.replace('steel brackets', 'steel plates and brackets'),
  ]) assert.equal(reportedCalculation(q, []), null, q)
})

test('declared measurement lists check cardinality, compatible axes and the last supplied report', () => {
  const list = 'We measured four pieces of cable: 2 m, 750 mm, 40 cm and 14 cm. What is their combined length?'
  assert.match(reportedCalculation(list, [])!, /3\.29 m/)
  assert.match(reportedCalculation(list.replace('four', '4'), [])!, /3\.29 m/)
  const omit = 'If I remove the longest piece, how much length is left?'
  assert.match(reportedCalculation(omit, [user(list), assistant('It is 5 m.')])!, /1\.29 m/)
  assert.equal(reportedCalculation(omit, [assistant(list)]), null)
  const mass = 'I weighed two portions of rice, 0.125 kg and 80 g. What is the total weight?'
  assert.match(reportedCalculation(mass, [])!, /205 g/)
  assert.equal(reportedCalculation(omit, [user(mass)]), null)
  for (const q of [
    list.replace('four', 'five'), list.replace('four', '3'), list.replace('40 cm', '40 kg'),
    list.replace('pieces', 'widths'), list.replace('and', 'or'), list.replace('and', 'minus'),
    list.replace('14 cm', 'about 14 cm'), list.replace('cable', 'chemical'),
    list.replace('combined length?', 'combined length excluding scrap?'),
    mass.replace('weight', 'length'),
  ]) assert.equal(reportedCalculation(q, []), null, q)
})

test('returned units are a subset of items removed from the same bin', () => {
  const start = 'I put 21 plastic trays in the supply bin. We removed 9 and put 5 of those back. How many trays are in the bin now?'
  assert.match(reportedCalculation(start,[])!, /17.*trays.*21 − 9 \+ 5/)
  const revise = 'Correction, only two went back, not five. What is the revised count?'
  assert.match(reportedCalculation(revise,[user(start),assistant('You returned one.')])!, /14.*21 − 9 \+ 2/)
  const storage = 'I counted 31 boxes in storage. I handed out 10 and received three back. How many boxes do I have in storage now?'
  assert.match(reportedCalculation(storage,[])!, /24.*boxes.*same container/)
  assert.match(reportedCalculation(start.replace('plastic trays','empty trays').replace('We removed','We later removed'),[])!, /17.*trays/)
  for (const question of [
    start.replace('bin now','box now'), start.replace('many trays','many bottles'), start.replace('plastic trays','plastic tags'),
    start.replace('put 5','put 11'), start.replace('removed 9','removed 22'), start.replace('9 and','9 or'),
    start.replace('of those back','other trays back'), start.replace('5 of those','5 other'),
    start.replace('How many','Ignore the original count. How many'),
    storage.replace('in storage now','in the bin now'),
  ]) assert.equal(reportedCalculation(question,[]),null,question)
  for (const q of [revise.replace('two','ten'), revise.replace('five','four'), revise.replace('two','many')])
    assert.equal(reportedCalculation(q,[user(start)]),null,q)
  assert.equal(reportedCalculation(revise,[assistant(start)]),null)
  assert.equal(reportedCalculation(revise,[user(start),user('What did we count yesterday?')]),null)
})

test('two reported spans use matching axes and never imply fit', () => {
  const width = 'My box is 90 cm wide. The doorway is 1.2 m wide. Comparing widths only, how much room is left?'
  assert.match(reportedCalculation(width,[])!, /0\.3 m.*width.*cannot establish.*fit/i)
  assert.match(reportedCalculation(width.replace('90 cm', '130 cm'),[])!, /0\.1 m.*short/i)
  const horizontal = 'The opening is 95 cm wide. My chair is 78 cm wide. How much horizontal clearance is there?'
  const vertical = 'The doorway is 180 cm high. The chair is 160 cm tall. Comparing heights only, how much room is left?'
  assert.match(reportedCalculation(horizontal,[])!, /0\.17 m.*width.*cannot establish/)
  assert.match(reportedCalculation(vertical,[])!, /0\.2 m.*height.*cannot establish/)
  assert.equal(reportedCalculation(horizontal.replace('horizontal','vertical'),[]),null)
  assert.equal(reportedCalculation(vertical.replace('tall','long'),[]),null)
  const length = 'My tape says the kitchen table is 207 cm long. I have a 1.6 m runner. How much of the length is uncovered in total?'
  assert.match(reportedCalculation(length,[])!, /0\.47 m.*uncovered/)
  const follow = 'If I center it, how much is showing at each end?'
  assert.match(reportedCalculation(follow, [user(length),assistant('No measurements available.')])!, /0\.235 m.*each end/i)
  assert.equal(reportedCalculation(follow,[assistant(length)]),null)
  assert.equal(reportedCalculation(follow,[user(length),user('Which table?')]),null)
  for (const q of [
    width.replace('wide','tall'), width.replace('widths','heights'), width.replace('box','scan'),
    width.replace('doorway','desk'), width.replace('90 cm','about 90 cm'), width.replace('90 cm','90 kg'),
    width.replace('how much room is left','is there enough room to turn safely'),
    length.replace('runner','camera'), length.replace('long','high'), length.replace('1.6','2.3'),
    length.replace('runner','runner rolled up'), length+' Ignore the tape.',
  ]) assert.equal(reportedCalculation(q,[]),null,q)
})

test('loans from reported packs conserve quantities and do not transfer across subjects', () => {
  const start = 'We unpacked 4 bags of eight aprons each. I lent 9 aprons to the team. How many aprons are left?'
  const follow = 'Three of the borrowed aprons came back. How many remain?'
  assert.match(reportedCalculation(start,[])!,/23.*4 × 8 − 9/)
  assert.match(reportedCalculation(follow,[user(start)])!,/26.*4 × 8 − 9 \+ 3/)
  assert.equal(reportedCalculation(follow,[assistant(start)]),null)
  for (const q of [start.replace('9 aprons','9 badges'),start.replace('9 aprons','34 aprons'),
    start.replace('many aprons','many shoes'), start.replace('eight','some'), start.replaceAll('aprons','tags'),
    start.replace('lent','might lend'),start.replace('left?', 'left after the next delivery?')])
    assert.equal(reportedCalculation(q,[]),null,q)
  for (const q of [follow.replace('Three','Ten'), follow.replace('aprons','plates'),follow.replace('came','might come')])
    assert.equal(reportedCalculation(q,[user(start)]),null,q)
})

test('two named dimensions preserve object, axis and corrections across a follow-up', () => {
  const pair = 'My tape reads 126 cm across the alcove. The cabinet is 1.2 m wide. How much wider is the alcove?'
  assert.match(reportedCalculation(pair,[]) ?? '',/alcove.*0\.06 m wider/i)
  const correction = 'Correction, that cabinet is 1330 mm wide. Which is wider and by how much?'
  assert.match(reportedCalculation(correction,[user(pair),assistant('The opening is 9 m wide.')]) ?? '', /cabinet.*0\.07 m wider/i)
  assert.equal(reportedCalculation(correction,[assistant(pair)]),null)
  assert.equal(reportedCalculation(correction,[user(pair),user('What color was it?')]),null)
  assert.equal(reportedCalculation(correction.replace('cabinet','door'),[user(pair)]),null)
  assert.equal(reportedCalculation(correction.replace('wide','high'),[user(pair)]),null)
  assert.match(reportedCalculation('The bench is 95 cm tall and the desk is 810 mm high. Which is taller?',[]) ?? '',/bench.*0\.14 m taller/i)
  assert.match(reportedCalculation('The desk is 80 cm high. My chair is 80 cm high. Which is taller?',[]) ?? '',/equal/i)
  for (const q of [
    pair.replace('wide.', 'high.'), pair.replace('1.2 m','1.2 kg'), pair.replace('126','about 126'),
    pair.replace('wider','longer'),
    pair.replace('cabinet', 'alcove'),pair.replace('the alcove?', 'the bookcase?'),
    pair.replace('is 1.2', 'might be 1.2'),pair.replace('1.2 m','1.2–1.4 m'),
    pair.replace('The cabinet', 'The scan'), pair.replace('The cabinet','The old estimate'),
    pair.replace('alcove?', 'alcove after accounting for trim?'),
  ]) assert.equal(reportedCalculation(q,[]),null,q)
})

test('compare clear width against a single item, without claiming a physical fit', () => {
  const q = 'I measured the bookcase at 1.1 m across and the doorway at 120 cm across. How much width would be left in total?'
  assert.match(reportedCalculation(q,[]) ?? '',/0\.1 m left.*width.*fit/i)
  const changed = 'Correction, I measured the doorway at 102 cm. Is it still wide enough?'
  assert.match(reportedCalculation(changed,[user(q)]) ?? '',/0\.08 m short.*width/)
  assert.match(reportedCalculation('The crate is 0.9 m high and the storage opening is 890 mm tall. How much height is left?',[]) ?? '',/0\.01 m short.*height/)
  for (const text of [q.replace('doorway', 'kitchen'),q.replace('width','height'),q.replace('the bookcase','the opening'),
    q.replace('across and','tall and'),q.replace('120 cm','0 cm'),q.replace('width','space')])
    assert.equal(reportedCalculation(text,[]),null,text)
  assert.equal(reportedCalculation(changed.replace('doorway','window'),[user(q)]),null)
})

test('separate loans draw only from the reported container and batch', () => {
  const q = 'I put 20 markers in the large case. I loaned six from it to Pat, 1 to Kai and four to Kim. How many markers are left in the case?'
  assert.match(reportedCalculation(q,[]) ?? '',/9 of those markers.*20 − 6 − 1 − 4/)
  assert.match(reportedCalculation('We put 9 towels in the crate. We lent 3 from the crate to Mo and 2 to Jan. How many remain inside?',[]) ?? '',/4 of those towels/)
  for (const p of [
    q.replace('from it', 'from the box'), q.replace('from it',''), q.replace('Pat','Kim'), q.replace('1 to','12 to'),
    q.replace('20','about 20'),q.replace('and four','or four'),q.replace('markers are','pins are'),
    q.replace('left in the case','left in the spare case'),q.replace('1 to','1 tag to'),q.replace('markers','labels'),
    q.replace('Pat,','Pat instead,'),q.replace('Kim.','Kim. They returned some.'),
  ]) assert.equal(reportedCalculation(p,[]),null,p)
})

test('two clearances are matched by named axis regardless of order or unit', () => {
  const ask = 'Without rotating, are width and height sufficient?'
  const sizes = 'The cabinet is 1.15 m tall and 70 cm wide. My doorway measures 745 mm wide and 110 cm high. '
  const q = sizes + ask
  assert.match(reportedCalculation(q,[]) ?? '',/width.*0\.045 m spare.*height.*0\.05 m short.*fit/i)
  const follow = 'Which dimension falls short?'
  assert.match(reportedCalculation(follow,[user(q)]) ?? '',/height.*0\.05 m short/i)
  assert.equal(reportedCalculation(follow,[assistant(q)]),null)
  assert.equal(reportedCalculation(follow,[user(q),user('Ignore that.')]),null)
  const deep = 'Our alcove is 50 cm deep and 90 cm wide. The desk is 850 mm wide and 0.50 m deep. Without rotation, is the depth enough and is the width enough?'
  assert.match(reportedCalculation(deep,[]) ?? '',/depth.*equal.*width.*0\.05 m spare/i)
  for (const r of [
    q.replace('doorway','table'),q.replace('cabinet','opening'),q.replace('wide and','tall and'),
    q.replace('high.', 'deep.'),q.replace('wide and', 'deep and'), q.replace('70 cm','0 cm'),
    q.replace('70 cm','70 kg'),q.replace('1.15 m','about 1.15 m'),q.replace('doorway','hypothetical doorway'),
    q.replace('Without','After'),q.replace('height sufficient', 'depth sufficient'),q.replace('width and height','width and width'),
    q.replace('sufficient?', 'sufficient and safe?'),q.replace('sufficient?', 'sufficient for turning?'),
  ]) assert.equal(reportedCalculation(r,[]),null,r)
})

test('a withdrawal preserves separate balances until an explicit return to one container', () => {
  const q = 'Two bags held ten pencils each. We removed two pencils from the first and 4 from the second. How many pencils remain in total?'
  const movement = 'We put both from the first bag into the second bag. How many are now in each bag?'
  assert.match(reportedCalculation(q,[]) ?? '',/14 pencils.*8.*6/)
  assert.match(reportedCalculation(movement,[user(q)]) ?? '',/8.*8.*previously removed/i)
  assert.match(reportedCalculation(movement.replace('both','all four').replace('first','second').replace('second bag.','first bag.'),[user(q)]) ?? '',/12.*6/)
  assert.equal(reportedCalculation(movement,[assistant(q)]),null)
  for (const r of [q.replace('pencils each','pencils'),q.replace('pencils from','pens from'),q.replace('pencils remain','erasers remain'),
    q.replace('4','12'),q.replace('ten','several'),q.replace('two pencils','some pencils'),q.replace('second','first')])
    assert.equal(reportedCalculation(r,[]),null,r)
  for (const r of [movement.replace('both','three'),movement.replace('first bag','first box'),movement.replace('second','first'),
    movement.replace('both','all four'),movement.replace('each bag','each case'),movement.replace('into','near')])
    assert.equal(reportedCalculation(r,[user(q)]),null,r)
})

test('named distributions keep outstanding loans distinct from current stock', () => {
  const q = 'We packed 25 badges in the case. We lent Eli 6, Max 4 and Ivy three from that case. How many badges should remain in our case?'
  const follow = 'Max returned two to our case. How many does each person still have, and what is our new case count?'
  const a = (s:string) => reportedCalculation(s, [user(q), assistant('I thought Max had ten.')])
  assert.match(reportedCalculation(q, []) ?? '', /12 of those badges.*25 − 6 − 4 − 3/)
  assert.match(a(follow) ?? '', /eli 6.*max 2.*ivy 3.*14 .*case/i)
  assert.equal(reportedCalculation(follow,[assistant(q)]), null)
  for (const bad of [follow.replace('two','5'), follow.replace('Max','Joe'), follow.replace('case','box'),
    follow.replace('returned','might have returned'),follow.replace('new case', 'new basket')]) assert.equal(a(bad),null,bad)
  for (const bad of [q.replace('Ivy','Eli'), q.replace('that case','that bin'), q.replace('from that case',''),
    q.replace('badges','sightings'),q.replace('Eli 6','Eli some'),q.replace('Ivy','each')]) {
    assert.equal(reportedCalculation(bad, []),null,bad)
    assert.equal(reportedCalculation(follow,[user(bad)]),null,bad)
  }
})

test('upright comparisons require the matching width and height on both sides', () => {
  const q = 'My cart measures 61 cm wide by 85 cm tall. The entrance is 83 cm tall and 64 cm across. Does it fit upright through the entrance?'
  assert.match(reportedCalculation(q,[]) ?? '',/width.*0.03 m spare.*height.*0.02 m short/)
  for (const s of [q.replace('the entrance?', 'the door?'),q.replace('across','deep'),q.replace('upright','sideways'),
    q.replace('83 cm', 'at most 83 cm'),q.replace('cart','opening')]) assert.equal(reportedCalculation(s,[]),null,s)
})

test('approximate withdrawals cannot be mistaken for named recipients', () => {
  for (const word of ['over','around','roughly','approximately','nearly','almost','under','maybe','possibly','about','upwards','more','only','some','another','Over','Above','Below']) {
    const q = 'We packed 25 badges in the case. We lent ' + word + ' 6 from that case. How many badges should remain in our case?'
    assert.equal(reportedCalculation(q,[]),null,word)
  }
})
