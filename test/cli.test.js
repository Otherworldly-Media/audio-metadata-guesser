// the command line: its commands, options, and what it says when something's wrong
const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const { MODELS, FFMPEG, NEEDS_MODELS, NEEDS_FFMPEG, clicks, bytesOf, writeWav, tempFolder, run, mirror } = require('./helpers')

const near = (bpm, expected) => Math.abs(bpm - expected) < 1.5

test('it says its version, and how it\'s used, with --help or no command', async () => {
  assert.strictEqual((await run(['--version'])).stdout.trim(), require('../package.json').version)
  assert.strictEqual((await run(['-v'])).stdout.trim(), require('../package.json').version)
  for (const args of [['--help'], ['-h'], []]) {
    const { status, stdout } = await run(args)
    assert.strictEqual(status, 0)
    assert.match(stdout, /^audio-metadata-guesser \d+\.\d+\.\d+: /)
    assert.match(stdout, /models fetch/)
  }
})

test('it fails, saying why, on what it can\'t do', async () => {
  const cases = [
    [['tempo', 'x.mp3'], /no command called tempo/],
    [['bpm'], /bpm needs a file to analyze/],
    [['bpm', 'x.mp3', '--start=-1'], /--start must be a number, 0 or more/],
    [['bpm', '-', '--sample-rate', 'fast'], /--sample-rate must be a number/],
    [['models', 'delete'], /models takes fetch, status, or path/],
    [['bpm', '-', '--loud'], /Unknown option '--loud'/]
  ]
  for (const [args, message] of cases) {
    const { status, stdout, stderr } = await run(args, { input: Buffer.alloc(0) })
    assert.strictEqual(status, 1, args.join(' '))
    assert.strictEqual(stdout, '')
    assert.match(stderr, /^audio-metadata-guesser: /)
    assert.match(stderr, message)
  }
})

test('tempos are estimated from pcm on stdin, at the sample rate it says', async () => {
  const at44 = await run(['bpm', '-'], { input: bytesOf(clicks(120, 30)) })
  assert.strictEqual(at44.status, 0)
  assert.ok(near(JSON.parse(at44.stdout).bpm, 120))
  const at22 = await run(['bpm', '-', '--sample-rate', '22050'], { input: bytesOf(clicks(140, 30, 22050)) })
  assert.ok(near(JSON.parse(at22.stdout).bpm, 140))
  assert.deepStrictEqual(JSON.parse((await run(['bpm', '-'], { input: Buffer.alloc(0) })).stdout), { bpm: 0 })
})

test('audio files are decoded with ffmpeg, from where --start says, for as long as --duration says', { skip: NEEDS_FFMPEG }, async () => {
  const folder = tempFolder()
  try {
    // (a minute and a half: 30 seconds of clicks at 90, then a minute at 128)
    const audio = new Float32Array(90 * 44100)
    audio.set(clicks(90, 30))
    audio.set(clicks(128, 60), 30 * 44100)
    const file = writeWav(path.join(folder.dir, 'clicks.wav'), audio)
    const ffmpeg = ['--ffmpeg', FFMPEG]
    assert.ok(near(JSON.parse((await run(['bpm', file, ...ffmpeg, '--duration', '30'])).stdout).bpm, 90))
    assert.ok(near(JSON.parse((await run(['bpm', file, ...ffmpeg, '--start', '30'])).stdout).bpm, 128))
    assert.ok(near(JSON.parse((await run(['bpm', file, '--start', '30', '--duration', '0'], { env: { FFMPEG_PATH: FFMPEG } })).stdout).bpm, 128))
  } finally {
    folder.remove()
  }
})

test('it says so when ffmpeg isn\'t there, or can\'t decode a file', { skip: NEEDS_FFMPEG }, async () => {
  const folder = tempFolder()
  try {
    const missing = await run(['bpm', 'any.mp3', '--ffmpeg', path.join(folder.dir, 'no-ffmpeg-here')])
    assert.strictEqual(missing.status, 1)
    assert.match(missing.stderr, /ffmpeg wasn't found/)
    const notAudio = path.join(folder.dir, 'notes.mp3')
    fs.writeFileSync(notAudio, 'not audio at all')
    const broken = await run(['bpm', notAudio, '--ffmpeg', FFMPEG])
    assert.strictEqual(broken.status, 1)
    assert.match(broken.stderr, /ffmpeg couldn't decode .*notes\.mp3 \(exit code \d+\)/)
  } finally {
    folder.remove()
  }
})

test('genres are guessed from pcm on stdin, as many styles as --top says, or all of them', { skip: NEEDS_MODELS }, async () => {
  const input = bytesOf(clicks(120, 20, 16000))
  const top = JSON.parse((await run(['genres', '-', '--sample-rate', '16000', '--models-dir', MODELS, '--top', '3'], { input })).stdout)
  assert.deepStrictEqual(Object.keys(top), ['styles', 'instrumental'])
  assert.strictEqual(top.styles.length, 3)
  assert.ok(top.styles.every(style => Number.isFinite(style.score) && String(style.score).length <= 5)) // (rounded to 3 places)
  const all = JSON.parse((await run(['genres', '-', '--sample-rate', '16000', '--top', '0'], { input, env: { AUDIO_METADATA_GUESSER_MODELS: MODELS } })).stdout)
  assert.strictEqual(all.styles.length, 400)
  const tooShort = JSON.parse((await run(['genres', '-', '--models-dir', MODELS], { input: bytesOf(clicks(120, 1)) })).stdout)
  assert.deepStrictEqual(tooShort, { styles: null, instrumental: null })
})

test('analyze estimates the tempo and guesses the genres of an audio file', { skip: NEEDS_MODELS || NEEDS_FFMPEG }, async () => {
  const folder = tempFolder()
  try {
    const file = writeWav(path.join(folder.dir, 'clicks.wav'), clicks(120, 30))
    const { status, stdout } = await run(['analyze', file, '--ffmpeg', FFMPEG, '--models-dir', MODELS, '--no-download'])
    assert.strictEqual(status, 0)
    const result = JSON.parse(stdout)
    assert.deepStrictEqual(Object.keys(result), ['bpm', 'styles', 'instrumental'])
    assert.ok(near(result.bpm, 120))
    assert.strictEqual(result.styles.length, 5)
  } finally {
    folder.remove()
  }
})

test('genres download the models first, when they\'re missing, unless --no-download says not to', { skip: NEEDS_MODELS }, async () => {
  const folder = tempFolder()
  const source = await mirror(MODELS)
  try {
    const input = bytesOf(clicks(120, 20, 16000))
    const refused = await run(['genres', '-', '--sample-rate', '16000', '--models-dir', folder.dir, '--models-url', source.url, '--no-download'], { input })
    assert.strictEqual(refused.status, 1)
    assert.match(refused.stderr, /genre models aren't in .* Run `audio-metadata-guesser models fetch`/)
    assert.strictEqual(source.asked.length, 0)
    const fetched = await run(['genres', '-', '--sample-rate', '16000', '--models-dir', folder.dir], { input, env: { AUDIO_METADATA_GUESSER_MODELS_URL: source.url } })
    assert.strictEqual(fetched.status, 0)
    assert.match(fetched.stderr, /downloaded discogs-effnet-bsdynamic-1\.onnx/)
    assert.strictEqual(JSON.parse(fetched.stdout).styles.length, 5)
    assert.strictEqual(source.asked.length, 5)
  } finally {
    source.close()
    folder.remove()
  }
})
