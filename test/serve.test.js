// `serve`: requests answered one after another, in order, including ones it can't do
const { test } = require('node:test')
const assert = require('node:assert')
const { MODELS, NEEDS_MODELS, clicks, tempFolder, served, mirror } = require('./helpers')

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

test('a request that isn\'t JSON ends the session, since where its pcm ends can\'t be known', async () => {
  const { status, answers } = await served([
    { id: 1, task: 'bpm', sampleRate: 44100, pcm: clicks(120, 1) },
    'this isn\'t JSON\n',
    { id: 2, task: 'bpm', sampleRate: 44100, pcm: clicks(120, 1) }
  ])
  assert.strictEqual(status, 1)
  assert.deepStrictEqual(answers, [{ id: 1, bpm: 0 }, { id: null, error: 'the request isn\'t JSON: this isn\'t JSON' }])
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
    assert.strictEqual(source.asked.length, 5, 'only once')
  } finally {
    source.close()
    folder.remove()
  }
})
