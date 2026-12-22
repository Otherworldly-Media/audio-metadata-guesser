// `serve`: requests answered one after another, in order, including ones it can't do
const { test } = require('node:test')
const assert = require('node:assert')
const { spawn } = require('child_process')
const { Readable, Writable } = require('stream')
const { serve } = require('../lib/serve')
const { FILES } = require('../lib/models')
const { CLI, MODELS, NEEDS_MODELS, clicks, tempFolder, requestBytes, served, mirror } = require('./helpers')

// runs serve in this process, reading `input`, resolving with its answers once it's closed; answered () is called at each
async function serveHere (input, answered = () => {}) {
  const answers = []
  const output = new Writable({
    write (line, encoding, done) {
      answers.push(JSON.parse(line))
      answered()
      done()
    }
  })
  await serve({ input, output, modelsDir: null, download: false })
  return answers
}

// `bytes`, arriving `size` bytes at a time
const inPieces = (bytes, size) => Readable.from((function * () {
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size)
})())

test('each request is answered in turn, with its id, including ones it can\'t do', async () => {
  const { status, answers } = await served([
    { id: 1, task: 'bpm', sampleRate: 44100, pcm: clicks(120, 30) },
    { id: 'two', task: 'tempo', sampleRate: 44100, pcm: clicks(90, 1) },
    { id: 3, task: 'bpm', sampleRate: 22050, pcm: clicks(140, 30, 22050) },
    { id: 4, task: 'bpm', pcm: clicks(140, 1) },
    { id: 5, task: 'bpm', sampleRate: -1, pcm: clicks(140, 1) }
  ])
  assert.strictEqual(status, 0)
  assert.deepStrictEqual(answers.map(answer => answer.id), [1, 'two', 3, 4, 5])
  assert.ok(Math.abs(answers[0].bpm - 120) < 1.5)
  assert.match(answers[1].error, /no task called "tempo"/)
  assert.ok(Math.abs(answers[2].bpm - 140) < 1.5)
  assert.match(answers[3].error, /sampleRate must be given/)
  assert.match(answers[4].error, /sampleRate must be given/)
})

test('blank lines between requests are skipped, and a request without its size has no pcm', async () => {
  const { answers } = await served([
    '\n\n',
    { id: 1, task: 'bpm', sampleRate: 44100, pcm: clicks(120, 30) },
    '\n',
    JSON.stringify({ id: 2, task: 'bpm', sampleRate: 44100 }) + '\n',
    JSON.stringify({ id: 3, task: 'bpm', sampleRate: 44100, bytes: -5 }) + '\n'
  ])
  assert.deepStrictEqual(answers.map(answer => answer.id), [1, 2, 3])
  assert.deepStrictEqual(answers.slice(1), [{ id: 2, bpm: 0 }, { id: 3, bpm: 0 }])
})

test('a request that isn\'t a JSON object ends the session, since where its pcm ends can\'t be known', async () => {
  for (const line of ['this isn\'t JSON', 'null', '42', '"bpm"', '[1, 2]']) {
    const { status, answers } = await served([
      { id: 1, task: 'bpm', sampleRate: 44100, pcm: clicks(120, 1) },
      `${line}\n`,
      { id: 2, task: 'bpm', sampleRate: 44100, pcm: clicks(120, 1) }
    ])
    assert.strictEqual(status, 1, line)
    assert.deepStrictEqual(answers, [{ id: 1, bpm: 0 }, { id: null, error: `the request isn't a JSON object: ${line}` }])
  }
})

test('requests are read the same however they\'re split up as they arrive', async () => {
  const bytes = requestBytes([
    { id: 1, task: 'bpm', sampleRate: 44100, pcm: clicks(120, 12) },
    '\n',
    { id: 2, task: 'tempo', sampleRate: 44100, pcm: clicks(120, 1) },
    { id: 3, task: 'bpm', sampleRate: 22050, pcm: clicks(90, 12, 22050) }
  ])
  const whole = await serveHere(Readable.from([bytes]))
  assert.deepStrictEqual(whole.map(answer => answer.id), [1, 2, 3])
  assert.ok(Math.abs(whole[0].bpm - 120) < 1.5)
  assert.match(whole[1].error, /no task called "tempo"/)
  assert.ok(Math.abs(whole[2].bpm - 90) < 1.5)
  for (const size of [7, 4093]) assert.deepStrictEqual(await serveHere(inPieces(bytes, size)), whole, `${size} bytes at a time`)
})

test('a request takes as long to read as it is long, however small the pieces it arrives in', async () => {
  const bytes = requestBytes([{ id: 1, task: 'nothing', sampleRate: 44100, pcm: new Float32Array(2 * 1024 * 1024) }]) // (8 MB, in 8,192 pieces)
  const started = Date.now()
  const [answer] = await serveHere(inPieces(bytes, 1024))
  assert.match(answer.error, /no task called "nothing"/)
  assert.ok(Date.now() - started < 1000, `it took ${Date.now() - started} ms`)
})

test('what\'s sent after a request is read once it\'s been answered, so requests sent all at once don\'t fill memory', async () => {
  const sent = 8
  let pulled = 0
  const input = new Readable({
    read () {
      if (pulled === sent) return this.push(null)
      pulled++
      this.push(requestBytes([{ id: pulled, task: 'bpm', sampleRate: 44100, pcm: clicks(120, 11) }]))
    }
  })
  const pulledWhenAnswered = []
  await serveHere(input, () => pulledWhenAnswered.push(pulled))
  assert.strictEqual(pulledWhenAnswered.length, sent)
  assert.ok(pulledWhenAnswered[0] <= 2, `${pulledWhenAnswered[0]} of the ${sent} requests were read before the first was answered`)
})

test('it stops, saying nothing, when the program reading its answers goes away', { timeout: 20000 }, async t => {
  const child = spawn(process.execPath, [CLI, 'serve'])
  t.after(() => child.kill())
  const closed = new Promise(resolve => child.on('close', resolve))
  let stderr = ''
  child.stderr.on('data', data => { stderr += data })
  child.stdin.on('error', () => {}) // (it stops reading)
  const request = requestBytes([{ id: 1, task: 'bpm', sampleRate: 44100, pcm: clicks(120, 11) }])
  child.stdin.write(request)
  await new Promise(resolve => child.stdout.once('data', resolve))
  child.stdout.destroy()
  child.stdin.write(request)
  assert.strictEqual(await closed, 1)
  assert.strictEqual(stderr, '')
})

test('a request whose pcm is cut short isn\'t answered', async () => {
  const { status, answers } = await served([JSON.stringify({ id: 1, task: 'bpm', sampleRate: 44100, bytes: 1000 }) + '\n' + 'only a few bytes'])
  assert.strictEqual(status, 0)
  assert.deepStrictEqual(answers, [])
})

test('it says so when the genre models are missing and it can\'t download them', async () => {
  const folder = tempFolder()
  try {
    const { answers: [answer] } = await served([{ id: 1, task: 'genres', sampleRate: 16000, pcm: clicks(120, 10, 16000) }], ['--models-dir', folder.dir, '--no-download'])
    assert.strictEqual(answer.id, 1)
    assert.match(answer.error, /genre models aren't in/)
  } finally {
    folder.remove()
  }
})

test('genres are guessed, as many styles as `top` says or all of them, or none for too little audio', { skip: NEEDS_MODELS }, async () => {
  const { answers: [heard, tooShort, top, wrongTop] } = await served([
    { id: 1, task: 'genres', sampleRate: 16000, pcm: clicks(120, 20, 16000) },
    { id: 2, task: 'genres', sampleRate: 16000, pcm: clicks(120, 1, 16000) },
    { id: 3, task: 'genres', sampleRate: 44100, pcm: clicks(120, 20), top: 3 },
    { id: 4, task: 'genres', sampleRate: 16000, pcm: clicks(120, 20, 16000), top: 'some' }
  ], ['--models-dir', MODELS, '--no-download'])
  assert.strictEqual(heard.styles.length, 400)
  assert.ok(heard.instrumental >= 0 && heard.instrumental <= 1)
  assert.deepStrictEqual(tooShort, { id: 2, styles: null, instrumental: null })
  assert.strictEqual(top.styles.length, 3)
  assert.strictEqual(wrongTop.styles.length, 400)
})

test('the genre models are downloaded the first time genres are asked for, if they\'re missing', { skip: NEEDS_MODELS }, async () => {
  const folder = tempFolder()
  const source = await mirror(MODELS)
  try {
    const { answers } = await served([
      { id: 1, task: 'genres', sampleRate: 16000, pcm: clicks(120, 20, 16000), top: 1 },
      { id: 2, task: 'genres', sampleRate: 16000, pcm: clicks(120, 20, 16000), top: 1 }
    ], ['--models-dir', folder.dir, '--models-url', source.url])
    assert.deepStrictEqual(answers.map(answer => answer.styles.length), [1, 1])
    assert.strictEqual(source.asked.length, FILES.length, 'only once')
  } finally {
    source.close()
    folder.remove()
  }
})
