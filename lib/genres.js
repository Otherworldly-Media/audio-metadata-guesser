// music styles guessed from audio by the genre models (see models.js), run with onnxruntime-web on mel spectrograms made with essentia's TensorflowInputMusiCNN (https://essentia.upf.edu/reference/std_TensorflowPredictEffnetDiscogs.html): 128 frames of 96 bands at a time, every 62 frames, whose scores are averaged; the voice/instrumental classifier's run on each of those patches' embeddings, whose scores are averaged too
const fs = require('fs')
const path = require('path')
const { getEssentia, compute, resample } = require('./essentia')
const { STYLE_MODEL, INSTRUMENTAL_MODEL } = require('./models')

const SAMPLE_RATE = 16000 // the rate the model expects
const FRAME = 512 // samples
const HOP = 256 // samples
const PATCH = 128 // frames
const PATCH_HOP = 62 // frames
const BANDS = 96
const BATCH = 64 // patches run through the models at a time, as essentia does, so long audio doesn't run them out of memory

let ort = null
const loaded = new Map() // models folder => its models, loading or loaded: { styles, instrumental, classes }

// onnxruntime-web, loaded once
function runtime () {
  if (!ort) {
    ort = require('onnxruntime-web')
    ort.env.wasm.numThreads = 1
    const dist = path.dirname(require.resolve('onnxruntime-web'))
    if (dist.includes('app.asar')) ort.env.wasm.wasmPaths = require('url').pathToFileURL(dist.replace('app.asar', 'app.asar.unpacked') + path.sep).href // (in an electron app's archive, its wasm has to be unpacked from it)
  }
  return ort
}

// the models in `dir`, loaded once however many ask for them while they load, and tried again next time if they can't be
function models (dir) {
  if (!loaded.has(dir)) {
    const loading = load(dir)
    loaded.set(dir, loading)
    loading.catch(() => loaded.delete(dir))
  }
  return loaded.get(dir)
}

async function load (dir) {
  const { InferenceSession } = runtime()
  const styles = await InferenceSession.create(fs.readFileSync(path.join(dir, `${STYLE_MODEL}.onnx`)))
  const instrumental = await InferenceSession.create(fs.readFileSync(path.join(dir, `${INSTRUMENTAL_MODEL}.onnx`)))
  const { classes } = JSON.parse(fs.readFileSync(path.join(dir, `${STYLE_MODEL}.json`), 'utf8'))
  return { styles, instrumental, classes }
}

// the mel bands of each frame of pcm
function frames (samples) {
  const essentia = getEssentia()
  const result = []
  for (let i = 0; i + FRAME <= samples.length; i += HOP) {
    const frame = essentia.arrayToVector(samples.subarray(i, i + FRAME))
    const { bands } = compute('TensorflowInputMusiCNN', frame)
    result.push(essentia.vectorToArray(bands))
    frame.delete()
    bands.delete()
  }
  return result
}

// what the models hear in mono 32-bit float pcm at `sampleRate` Hz: { styles: [{ name, score }] (every style the model knows, surest first, scored from 0 to 1, named "Genre---Style" as Discogs names them), instrumental (how sure it is that it's an instrumental, from 0 to 1) }, or null if there's too little of it (under about 2 seconds)
//
// `batch` is how many patches are run through the models at a time, which doesn't change what they hear
async function guessGenres (samples, { sampleRate = SAMPLE_RATE, modelsDir, batch = BATCH }) {
  const bands = frames(resample(samples, sampleRate, SAMPLE_RATE))
  const starts = []
  for (let i = 0; i + PATCH <= bands.length; i += PATCH_HOP) starts.push(i)
  if (!starts.length) return null
  const { styles, instrumental, classes } = await models(modelsDir)
  const totals = new Float64Array(classes.length) // (each style's scores, added up)
  let instrumentalTotal = 0
  for (let first = 0; first < starts.length; first += batch) {
    const patches = starts.slice(first, first + batch)
    const input = new Float32Array(patches.length * PATCH * BANDS)
    patches.forEach((start, patch) => { for (let f = 0; f < PATCH; f++) input.set(bands[start + f], (patch * PATCH + f) * BANDS) })
    const output = await styles.run({ [styles.inputNames[0]]: new ort.Tensor('float32', input, [patches.length, PATCH, BANDS]) })
    const scores = output[styles.outputNames[0]].data // (each patch's styles' scores)
    for (let patch = 0; patch < patches.length; patch++) for (let c = 0; c < classes.length; c++) totals[c] += scores[patch * classes.length + c]
    const embeddings = output[styles.outputNames[1]]
    const voices = (await instrumental.run({ [instrumental.inputNames[0]]: new ort.Tensor('float32', embeddings.data, embeddings.dims) }))[instrumental.outputNames[0]].data // (for each patch: how sure it is that it's an instrumental, then that it has a voice)
    for (let patch = 0; patch < patches.length; patch++) instrumentalTotal += voices[patch * 2]
  }
  if (![...totals, instrumentalTotal].every(Number.isFinite)) throw new Error('the genres can\'t be guessed from this audio, since its samples are far outside the range of -1 to 1; is it 32-bit float pcm?')
  return {
    styles: classes.map((name, i) => ({ name, score: totals[i] / starts.length })).sort((a, b) => b.score - a.score),
    instrumental: instrumentalTotal / starts.length
  }
}

module.exports = { guessGenres, SAMPLE_RATE }
