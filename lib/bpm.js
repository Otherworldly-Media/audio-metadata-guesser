// tempo estimates with essentia's RhythmExtractor2013 "degara" method (https://essentia.upf.edu/reference/std_RhythmExtractor2013.html), which can be off by half or double
const { getEssentia, compute, resample } = require('./essentia')

const SAMPLE_RATE = 44100 // the rate the beat tracker expects
const MIN_SECONDS = 10 // less audio than this isn't enough to go on
const MAX_SECONDS = 2 * 60 * 60 // about the most audio essentia has the memory for
const MIN_BPM = 40
const MAX_BPM = 208

// the tempo of the first `maxSeconds` of mono 32-bit float pcm at `sampleRate` Hz, in beats per minute, or 0 if there's too little of it or it hasn't a tempo
//
// on silence the beat tracker gives tempos far outside the range it was asked for, so those are 0 too
function estimateBpm (samples, sampleRate = SAMPLE_RATE, maxSeconds = MAX_SECONDS) {
  samples = resample(samples.subarray(0, maxSeconds * sampleRate), sampleRate, SAMPLE_RATE)
  if (samples.length < SAMPLE_RATE * MIN_SECONDS) return 0
  const essentia = getEssentia()
  const signal = essentia.arrayToVector(samples)
  try {
    const { bpm, ticks, estimates, bpmIntervals } = compute('RhythmExtractor2013', signal, MAX_BPM, 'degara', MIN_BPM)
    for (const vector of [ticks, estimates, bpmIntervals]) vector.delete() // (they're in essentia's memory, which nothing else frees)
    return bpm >= MIN_BPM && bpm <= MAX_BPM ? bpm : 0
  } finally {
    signal.delete()
  }
}

module.exports = { estimateBpm, SAMPLE_RATE, MIN_SECONDS }
