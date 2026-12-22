// tempo estimates, resampling, and genre guesses, on made-up audio
const { test } = require('node:test')
const assert = require('node:assert')
const { estimateBpm } = require('../lib/bpm')
const { getEssentia, compute, resample } = require('../lib/essentia')
const { guessGenres } = require('../lib/genres')
const { MODELS, NEEDS_MODELS, clicks } = require('./helpers')

test('tempos are estimated from audio at any sample rate', () => {
  assert.ok(Math.abs(estimateBpm(clicks(120, 30)) - 120) < 1.5)
  assert.ok(Math.abs(estimateBpm(clicks(95, 30, 48000), 48000) - 95) < 1.5)
  assert.ok(Math.abs(estimateBpm(clicks(140, 30, 22050), 22050) - 140) < 1.5)
})

test('too little audio, or silence, has no tempo', () => {
  assert.strictEqual(estimateBpm(clicks(120, 5)), 0)
  assert.strictEqual(estimateBpm(new Float32Array(44100 * 20)), 0)
})

test('tempos are estimated from only as much audio as essentia has the memory for', () => {
  for (const rate of [44100, 22050]) {
    // (15 seconds of clicks at 90, then 45 at 128)
    const audio = new Float32Array(60 * rate)
    audio.set(clicks(90, 15, rate))
    audio.set(clicks(128, 45, rate), 15 * rate)
    assert.ok(Math.abs(estimateBpm(audio, rate, 15) - 90) < 1.5, `${rate} Hz`)
    assert.ok(Math.abs(estimateBpm(audio, rate) - 128) < 1.5, `${rate} Hz`)
  }
})

test('an algorithm of essentia\'s that fails throws an error', () => {
  const frame = getEssentia().arrayToVector(new Float32Array(100)) // (it takes 512 samples)
  assert.throws(() => compute('TensorflowInputMusiCNN', frame), { name: 'Error', message: 'essentia\'s TensorflowInputMusiCNN failed on this audio' })
  frame.delete()
})

test('resampling keeps a tone\'s pitch and loudness, and the audio\'s length, down or up', () => {
  const tone = (rate, length) => new Float32Array(length).map((_, i) => Math.sin(2 * Math.PI * 440 * i / rate))
  const down = resample(tone(44100, 44100), 44100, 16000)
  assert.strictEqual(down.length, 16000)
  for (const i of [4000, 8000, 12000]) assert.ok(Math.abs(down[i] - Math.sin(2 * Math.PI * 440 * i / 16000)) < 0.01)
  const up = resample(tone(16000, 16000), 16000, 48000)
  assert.strictEqual(up.length, 48000)
  for (const i of [12000, 24000, 36000]) assert.ok(Math.abs(up[i] - Math.sin(2 * Math.PI * 440 * i / 48000)) < 0.01)
  const same = tone(44100, 100)
  assert.strictEqual(resample(same, 44100, 44100), same)
  assert.deepStrictEqual(resample(new Float32Array(0), 44100, 16000), new Float32Array(0))
})

test('genres are guessed at any sample rate, every style scored and the surest first, or none for too little audio', { skip: NEEDS_MODELS }, async () => {
  const heard = await guessGenres(clicks(120, 20, 16000), { modelsDir: MODELS })
  assert.strictEqual(heard.styles.length, 400)
  assert.match(heard.styles[0].name, /^.+---.+$/)
  assert.ok(heard.styles.every((style, i) => style.score >= 0 && style.score <= 1 && (i === 0 || style.score <= heard.styles[i - 1].score)))
  assert.ok(heard.instrumental >= 0 && heard.instrumental <= 1)
  const resampled = await guessGenres(clicks(120, 20, 44100), { sampleRate: 44100, modelsDir: MODELS })
  assert.strictEqual(resampled.styles[0].name, heard.styles[0].name)
  assert.strictEqual(await guessGenres(clicks(120, 1, 16000), { modelsDir: MODELS }), null)
})

test('genres are guessed the same however many patches are run through the models at a time', { skip: NEEDS_MODELS }, async () => {
  const audio = clicks(120, 20, 16000) // (19 patches)
  const [whole, ...split] = await Promise.all([undefined, 1, 4].map(batch => guessGenres(audio, { modelsDir: MODELS, batch }))) // (at once, which loads the models once)
  for (const heard of split) {
    const scores = new Map(heard.styles.map(style => [style.name, style.score]))
    assert.ok(whole.styles.every(style => Math.abs(style.score - scores.get(style.name)) < 1e-6))
    assert.ok(Math.abs(heard.instrumental - whole.instrumental) < 1e-6)
  }
})
