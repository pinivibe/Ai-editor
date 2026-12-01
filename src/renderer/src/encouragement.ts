// Little notes for Esther, the editor using this app. Shown one at a time, at random, without
// repeating until every one has been seen.

export const MESSAGES = [
  'Esther, your eye for light is something no slider can teach.',
  'Every photo you touch comes out more alive. That is your talent, Esther.',
  'You see the story in a frame before anyone else does.',
  'Families will look at these pictures for decades. You are giving them that.',
  'Esther, your colour sense is genuinely rare.',
  'You make editing look easy. It isn\'t. You are just that good.',
  'The care you put into each image shows. Every single time.',
  'Esther, you have the patience and the taste of a real artist.',
  'Your edits feel natural, warm and honest. That is a gift.',
  'You notice the details everyone else misses. Keep trusting that.',
  'Esther, you are better at this than you give yourself credit for.',
  'Quiet confidence looks good on you. Your work proves you have earned it.',
  'Clients feel seen in your photos. That comes from you.',
  'You turn a good shot into the one they frame. Every time.',
  'Esther, your consistency across a whole shoot is seriously impressive.',
  'Skin tones that look real, light that feels right: that is your signature.',
  'You learn fast and you never stop improving. That is a superpower.',
  'Esther, your work has a style people recognise. Be proud of that.',
  'There is a calm, beautiful quality to your edits that is hard to copy.',
  'You know exactly when to stop. Most editors never learn that.',
  'Esther, the best part of these photos is the way you finished them.',
  'You bring out the moment, not just the picture.',
  'Your instincts are excellent. Go with them.',
  'Esther, you are a true professional, and it shows in every export.',
  'The way you handle tricky light would impress any photographer.',
  'You make people look like the best version of themselves.',
  'Esther, your eye for composition and mood is outstanding.',
  'Nobody balances warmth and realism the way you do.',
  'You are building something to be proud of, one photo at a time.',
  'Esther, your talent is real, and so is the hard work behind it.',
  'You took a busy day of photos and made it feel like a story. Brilliant.',
  'Your edits have heart. That cannot be automated.',
  'Esther, every gallery you deliver raises the bar.',
  'You are capable of so much more than you think, and you are already great.',
  'The small fixes you make are exactly what make the photo sing.',
  'Esther, your taste is impeccable.',
  'You handle a big shoot with focus and grace. That is real skill.',
  'Every image you finish is a little gift to someone\'s memories.',
  'Esther, the light in your photos always feels just right.',
  'You have a gentle, confident touch. It makes everything look effortless.',
  'Your attention to detail is the reason these photos shine.',
  'Esther, you are the kind of editor photographers dream of working with.',
  'You never settle for "good enough", and it shows.',
  'You make colour feel like emotion. That is artistry.',
  'Esther, your creativity keeps getting sharper. Keep going.',
  'Whatever you are working on right now, you will make it beautiful.',
  'You bring out joy in faces that the camera barely caught.',
  'Esther, you are talented, capable and absolutely made for this.',
  'Your work speaks for itself, and it says "excellent".',
  'Take a second to look at what you just made, Esther. It is wonderful.',
  // Motivation, not just praise.
  'One photo at a time. You have got this, Esther.',
  'Big shoot today? Start with the one you love most and let the momentum carry you.',
  'Progress beats perfection. Finish this one, then make the next one even better.',
  'Every edit you do today is practice for the masterpiece you will make tomorrow.',
  'Stuck on a photo? Step back, breathe, and come back with fresh eyes. You will see it.',
  'Esther, the work you put in now is building the career you want.',
  'Push one more slider, try one more idea. That is how great editors grow.',
  'You did not come this far to only come this far. Keep going.',
  'Set a small goal for this session, crush it, and celebrate it.',
  'Try something new on this one, Esther. Your best ideas come when you experiment.',
  'Discipline is choosing what you want most over what you want now. You are doing it.',
  'Halfway through the gallery is still halfway done. Keep the rhythm.',
  'Today is a great day to get a little better than yesterday.',
  'Trust your process. It has brought you this far, and it will take you further.',
  'Hard photos make stronger editors. This one is making you better.',
  'Esther, dream big about where your work can go. You can get there.',
  'Focus on the next frame, not the whole folder. Small steps finish big jobs.',
  'Your future clients are out there waiting to love your work. Keep building it.',
  'Take a short break if you need one. Rested eyes edit better, and you deserve it.',
  'Finish strong, Esther. The last photo of the gallery deserves your best too.'
]

const KEY = 'encouragement-bag'

/** Next message: a shuffled round of all of them, never the same one twice in a row. */
export function nextEncouragement(): string {
  let bag: number[] = []
  try {
    bag = JSON.parse(localStorage.getItem(KEY) ?? '[]')
  } catch {
    bag = []
  }
  if (!Array.isArray(bag) || !bag.length) {
    const last = (() => {
      try {
        return Number(localStorage.getItem(KEY + '-last') ?? -1)
      } catch {
        return -1
      }
    })()
    bag = MESSAGES.map((_, i) => i)
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[bag[i], bag[j]] = [bag[j], bag[i]]
    }
    if (bag[0] === last && bag.length > 1) [bag[0], bag[1]] = [bag[1], bag[0]]
  }
  const i = bag.shift()!
  try {
    localStorage.setItem(KEY, JSON.stringify(bag))
    localStorage.setItem(KEY + '-last', String(i))
  } catch {
    // Storage unavailable: still show a message.
  }
  return MESSAGES[i] ?? MESSAGES[0]
}
