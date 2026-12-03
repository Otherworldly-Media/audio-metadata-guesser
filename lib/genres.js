// music styles guessed from audio by the genre models (see models.js), run with onnxruntime-web on mel spectrograms made with essentia's TensorflowInputMusiCNN (https://essentia.upf.edu/reference/std_TensorflowPredictEffnetDiscogs.html): 128 frames of 96 bands at a time, every 62 frames, whose scores are averaged; the voice/instrumental classifier's run on each of those patches' embeddings, whose scores are averaged too
const fs = require('fs')
const path = require('path')
const { getEssentia, resample } = require('./essentia')
const { STYLE_MODEL, INSTRUMENTAL_MODEL } = require('./models')

const SAMPLE_RATE = 16000 // the rate the model expects
const FRAME = 512 // samples
const HOP = 256 // samples
const PATCH = 128 // frames
const PATCH_HOP = 62 // frames
const BANDS = 96

let ort = null
const loaded = new Map() // models folder => { styles, instrumental, classes }

// the models in `dir`, loaded once
async function models (dir) {
  if (loaded.has(dir)) return loaded.get(dir)
  if (!ort) {
    ort = require('onnxruntime-web')
    ort.env.wasm.numThreads = 1
    const dist = path.dirname(require.resolve('onnxruntime-web'))
    if (dist.includes('app.asar')) ort.env.wasm.wasmPaths = require('url').pathToFileURL(dist.replace('app.asar', 'app.asar.unpacked') + path.sep).href // (in an electron app's archive, its wasm has to be unpacked from it)
  }
  const styles = await ort.InferenceSession.create(fs.readFileSync(path.join(dir, `${STYLE_MODEL}.onnx`)))
  const instrumental = await ort.InferenceSession.create(fs.readFileSync(path.join(dir, `${INSTRUMENTAL_MODEL}.onnx`)))
  const { classes } = JSON.parse(fs.readFileSync(path.join(dir, `${STYLE_MODEL}.json`), 'utf8'))
  const result = { styles, instrumental, classes }
  loaded.set(dir, result)
  return result
}

// the mel bands of each frame of pcm
function frames (samples) {
  const essentia = getEssentia()
  const result = []
  for (let i = 0; i + FRAME <= samples.length; i += HOP) {
    const frame = essentia.arrayToVector(samples.subarray(i, i + FRAME))
    const { bands } = essentia.TensorflowInputMusiCNN(frame)
    result.push(essentia.vectorToArray(bands))
    frame.delete()
    bands.delete()
  }
  return result
}

// what the models hear in mono 32-bit float pcm at `sampleRate` Hz: { styles: [{ name, score }] (every style the model knows, surest first, scored from 0 to 1, named "Genre---Style" as Discogs names them), instrumental (how sure it is that it's an instrumental, from 0 to 1) }, or null if there's too little of it (under about 2 seconds)
async function guessGenres (samples, { sampleRate = SAMPLE_RATE, modelsDir }) {
  const bands = frames(resample(samples, sampleRate, SAMPLE_RATE))
  const starts = []
  for (let i = 0; i + PATCH <= bands.length; i += PATCH_HOP) starts.push(i)
  if (!starts.length) return null
  const input = new Float32Array(starts.length * PATCH * BANDS)
  starts.forEach((start, patch) => { for (let f = 0; f < PATCH; f++) input.set(bands[start + f], (patch * PATCH + f) * BANDS) })
  const { styles, instrumental, classes } = await models(modelsDir)
  const output = await styles.run({ [styles.inputNames[0]]: new ort.Tensor('float32', input, [starts.length, PATCH, BANDS]) })
  const scores = output[styles.outputNames[0]].data // (each patch's styles' scores)
  const average = new Float64Array(classes.length)
  for (let patch = 0; patch < starts.length; patch++) for (let c = 0; c < classes.length; c++) average[c] += scores[patch * classes.length + c] / starts.length
  const embeddings = output[styles.outputNames[1]]
  const voices = (await instrumental.run({ [instrumental.inputNames[0]]: new ort.Tensor('float32', embeddings.data, embeddings.dims) }))[instrumental.outputNames[0]].data // (for each patch: how sure it is that it's an instrumental, then that it has a voice)
  let instrumentalScore = 0
  for (let patch = 0; patch < starts.length; patch++) instrumentalScore += voices[patch * 2] / starts.length
  return {
    styles: classes.map((name, i) => ({ name, score: average[i] })).sort((a, b) => b.score - a.score),
    instrumental: instrumentalScore
  }
}

module.exports = { guessGenres, SAMPLE_RATE }
