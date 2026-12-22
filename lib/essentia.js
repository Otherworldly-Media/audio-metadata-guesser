// essentia.js, loaded once, and resampling the audio handed to it
let essentia = null

function getEssentia () {
  if (!essentia) {
    const { Essentia, EssentiaWASM } = require('essentia.js')
    essentia = new Essentia(EssentiaWASM)
  }
  return essentia
}

// the results of one of essentia's algorithms, with the numbers its c++ throws turned into errors
function compute (algorithm, ...input) {
  try {
    return getEssentia()[algorithm](...input)
  } catch (error) {
    throw error instanceof Error ? error : new Error(`essentia's ${algorithm} failed on this audio`)
  }
}

const LOBES = 8 // the lanczos window's size, in zero crossings each side
const STEPS = 1024 // points in the filter's table per zero crossing

const sinc = (x) => x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)

// a table of the lanczos-windowed sinc filter, sinc(x) * sinc(x / LOBES), from x = 0 to LOBES (it's symmetrical, and 0 past LOBES), at STEPS points per zero crossing
const FILTER = Float64Array.from({ length: LOBES * STEPS + 1 }, (_, i) => i < LOBES * STEPS ? sinc(i / STEPS) * sinc(i / STEPS / LOBES) : 0)

// the filter at x, in between the table's points
function filter (x) {
  const at = Math.abs(x) * STEPS
  const i = Math.floor(at)
  return i < LOBES * STEPS ? FILTER[i] + (FILTER[i + 1] - FILTER[i]) * (at - i) : 0
}

// mono 32-bit float pcm at `to` Hz, from pcm at `from` Hz, with a lanczos-windowed sinc filter, which is widened when downsampling so it filters out what the new rate can't hold
//
// (essentia.js's own Resample isn't in its build)
function resample (samples, from, to) {
  if (from === to) return samples
  const ratio = from / to
  const scale = Math.min(1, to / from)
  const reach = LOBES / scale
  const output = new Float32Array(Math.floor(samples.length / ratio))
  for (let i = 0; i < output.length; i++) {
    const center = i * ratio
    const first = Math.max(0, Math.ceil(center - reach))
    const last = Math.min(samples.length - 1, Math.floor(center + reach))
    let sum = 0
    let weights = 0
    for (let j = first; j <= last; j++) {
      const weight = filter((center - j) * scale)
      sum += samples[j] * weight
      weights += weight
    }
    output[i] = weights ? sum / weights : 0
  }
  return output
}

module.exports = { getEssentia, compute, resample }
