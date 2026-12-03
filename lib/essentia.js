// essentia.js, loaded once, and resampling the audio handed to it
let essentia = null

function getEssentia () {
  if (!essentia) {
    const { Essentia, EssentiaWASM } = require('essentia.js')
    essentia = new Essentia(EssentiaWASM)
  }
  return essentia
}

const LOBES = 8 // the lanczos window's size, in zero crossings each side

const sinc = (x) => x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)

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
      const x = (center - j) * scale
      const weight = sinc(x) * sinc(x / LOBES)
      sum += samples[j] * weight
      weights += weight
    }
    output[i] = weights ? sum / weights : 0
  }
  return output
}

module.exports = { getEssentia, resample }
