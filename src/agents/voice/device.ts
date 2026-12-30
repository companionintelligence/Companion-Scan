// Adapted from Companion Avatar. See LICENSE for terms and the required LifeScope notice.
/**
 * How long the device is left alone after its voice was cut off, ms. Safari reports the end of that sentence a moment
 * late, and takes it for the end of the one that is being said by then.
 */
export const CUT_OFF = 150

/**
 * Whose voice a device's own voice is. A device lists voices by name and says nothing of who is speaking, so the
 * English voices Apple and Microsoft ship are known by theirs. Google's say it in the name.
 */
const names = {
  female:
    'female|Allison|Aria|Ava|Catherine|Emma|Fiona|Hazel|Heera|Isha|Jenny|Joelle|Karen|Kate|Libby|Martha|Matilda|' +
    'Michelle|Moira|Nicky|Noelle|Samantha|Serena|Sonia|Stephanie|Susan|Tessa|Veena|Victoria|Zira|Zoe',
  male:
    'male|Aaron|Alex|Andrew|Arthur|Brian|Christopher|Daniel|David|Eric|Evan|George|Gordon|Guy|Jamie|Lee|Malcolm|' +
    'Mark|Nathan|Oliver|Ravi|Rishi|Ryan|Thomas|Tom',
}
type Gender = keyof typeof names

const genderOf = (text: string): Gender | undefined =>
  (Object.keys(names) as Gender[]).find((gender) =>
    new RegExp(`(?:^|[^a-z])(?:${names[gender]})(?:$|[^a-z])`, 'i').test(text),
  )

/**
 * The voice of this device to speak with. `wanted` is the voice chosen in the settings, or whether to sound like a
 * woman or a man, and then `accent` is the way of speaking to look for, such as en-GB. Undefined leaves it to the
 * device.
 *
 * A voice that works on the device comes before one that sends the words to a server, and the right accent before a
 * finer voice. With no name to go by, the accent alone decides.
 */
export function deviceVoice(
  voices: readonly SpeechSynthesisVoice[],
  wanted: string,
  accent = 'en-US',
  alternate = false,
): SpeechSynthesisVoice | undefined {
  const chosen = voices.find(({ voiceURI, name }) => voiceURI === wanted || name === wanted)
  if (chosen) return chosen
  const gender = genderOf(wanted)
  if (!gender) return undefined
  const speaks = ({ lang }: SpeechSynthesisVoice, language: string) =>
    lang.replace('_', '-').toLowerCase() === language.toLowerCase()
  const worth = (voice: SpeechSynthesisVoice) =>
    (voice.localService ? 8 : 0) +
    (speaks(voice, accent) ? 4 : 0) +
    (speaks(voice, 'en-US') ? 2 : 0) +
    (/premium|enhanced|natural/i.test(voice.name + voice.voiceURI) ? 1 : 0)
  const [best, ...others] = voices
    .filter(({ name, lang }) => /^en\b/i.test(lang.replace('_', '-')) && genderOf(name) === gender)
    .sort((a, b) => worth(b) - worth(a))
  // June and Iris share an accent. Prefer a second speaker for Iris if this does
  // not trade a local voice for a network voice or change the language.
  if (best && alternate) {
    const speaker = (v: SpeechSynthesisVoice) => v.name.replace(/\s*\((?:premium|enhanced|natural)\)$/i, '')
    return (
      others.find(
        (v) =>
          v.localService === best.localService &&
          speaks(v, best.lang.replace('_', '-')) &&
          speaker(v) !== speaker(best),
      ) ?? best
    )
  }
  return best ?? voices.find((voice) => speaks(voice, accent) && !genderOf(voice.name))
}
