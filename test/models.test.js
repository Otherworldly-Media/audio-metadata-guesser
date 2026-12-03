// the genre models: where they're kept, checking them, and downloading them
const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const models = require('../lib/models')
const { MODELS, NEEDS_MODELS, tempFolder, run, mirror } = require('./helpers')

// runs `fn` with process.platform and environment variables changed, putting them back after
function withSystem ({ platform, env = {} }, fn) {
  const was = Object.getOwnPropertyDescriptor(process, 'platform')
  const saved = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]))
  if (platform) Object.defineProperty(process, 'platform', { value: platform })
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  try {
    return fn()
  } finally {
    Object.defineProperty(process, 'platform', was)
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

test('the models are kept where $AUDIO_METADATA_GUESSER_MODELS says, or in the os\'s cache folder', () => {
  const home = os.homedir()
  const none = { AUDIO_METADATA_GUESSER_MODELS: undefined, XDG_CACHE_HOME: undefined, LOCALAPPDATA: undefined }
  assert.strictEqual(withSystem({ env: { ...none, AUDIO_METADATA_GUESSER_MODELS: 'somewhere' } }, models.defaultModelsDir), path.resolve('somewhere'))
  assert.strictEqual(withSystem({ platform: 'linux', env: none }, models.defaultModelsDir), path.join(home, '.cache', 'audio-metadata-guesser', 'models'))
  assert.strictEqual(withSystem({ platform: 'linux', env: { ...none, XDG_CACHE_HOME: '/caches' } }, models.defaultModelsDir), path.join('/caches', 'audio-metadata-guesser', 'models'))
  assert.strictEqual(withSystem({ platform: 'darwin', env: none }, models.defaultModelsDir), path.join(home, 'Library', 'Caches', 'audio-metadata-guesser', 'models'))
  assert.strictEqual(withSystem({ platform: 'win32', env: none }, models.defaultModelsDir), path.join(home, 'AppData', 'Local', 'audio-metadata-guesser', 'models'))
  assert.strictEqual(withSystem({ platform: 'win32', env: { ...none, LOCALAPPDATA: 'C:\\Local' } }, models.defaultModelsDir), path.join('C:\\Local', 'audio-metadata-guesser', 'models'))
})

test('the models are downloaded from UPF, or where $AUDIO_METADATA_GUESSER_MODELS_URL says', () => {
  assert.strictEqual(withSystem({ env: { AUDIO_METADATA_GUESSER_MODELS_URL: undefined } }, models.defaultModelsUrl), 'https://essentia.upf.edu/models')
  assert.strictEqual(withSystem({ env: { AUDIO_METADATA_GUESSER_MODELS_URL: 'https://mirror.example/models' } }, models.defaultModelsUrl), 'https://mirror.example/models')
})

test('models path says where they\'re kept, and models status which of their files are missing or aren\'t right', async () => {
  const folder = tempFolder()
  try {
    assert.strictEqual((await run(['models', 'path', '--models-dir', folder.dir])).stdout.trim(), folder.dir)
    assert.strictEqual((await run(['models', 'path'], { env: { AUDIO_METADATA_GUESSER_MODELS: folder.dir } })).stdout.trim(), folder.dir)
    fs.writeFileSync(path.join(folder.dir, 'LICENSE.txt'), 'not the license')
    const { status, stdout } = await run(['models', 'status', '--models-dir', folder.dir])
    assert.strictEqual(status, 0)
    assert.deepStrictEqual(JSON.parse(stdout), { dir: folder.dir, complete: false, missing: models.FILES.map(file => file.name) })
  } finally {
    folder.remove()
  }
})

test('a download that isn\'t the expected file, or isn\'t there, fails, and nothing\'s kept', async () => {
  const folder = tempFolder()
  const wrong = await mirror(folder.dir, { wrong: true })
  const empty = await mirror(path.join(folder.dir, 'nothing'))
  try {
    const mismatched = await run(['models', 'fetch', '--models-dir', folder.dir, '--models-url', wrong.url])
    assert.strictEqual(mismatched.status, 1)
    assert.match(mismatched.stderr, /isn't the expected file/)
    const missing = await run(['models', 'fetch', '--models-dir', folder.dir, '--models-url', `${empty.url}/`])
    assert.strictEqual(missing.status, 1)
    assert.match(missing.stderr, /HTTP 404/)
    assert.ok(empty.asked.every(asked => !asked.includes('//')), 'a url ending in / is joined without another')
    assert.deepStrictEqual(fs.readdirSync(folder.dir), [])
  } finally {
    wrong.close()
    empty.close()
    folder.remove()
  }
})

test('the models are downloaded from a mirror, by two processes at once, saying how far along they are', { skip: NEEDS_MODELS }, async () => {
  const folder = tempFolder()
  const source = await mirror(MODELS)
  try {
    const both = await Promise.all([1, 2].map(() => run(['models', 'fetch', '--models-dir', folder.dir, '--models-url', source.url, '--progress'])))
    for (const { status, stdout, stderr } of both) {
      assert.strictEqual(status, 0)
      const lines = stdout.trim().split('\n').map(line => JSON.parse(line))
      assert.deepStrictEqual(lines.at(-1), { done: true })
      assert.deepStrictEqual(lines.at(-2), { received: models.TOTAL_BYTES, total: models.TOTAL_BYTES })
      assert.ok(lines.length > 3)
      assert.ok(lines.slice(0, -1).every((line, i, all) => i === 0 || line.received >= all[i - 1].received))
      assert.match(stderr, /downloaded LICENSE\.txt/)
    }
    assert.ok(source.asked.includes('/models/music-style-classification/discogs-effnet/discogs-effnet-bsdynamic-1.onnx'))
    assert.strictEqual(JSON.parse((await run(['models', 'status', '--models-dir', folder.dir])).stdout).complete, true)
    assert.deepStrictEqual(fs.readdirSync(folder.dir).filter(name => name.endsWith('.tmp')), [])
    const asked = source.asked.length
    const again = await run(['models', 'fetch', '--models-dir', folder.dir, '--models-url', source.url, '--progress'])
    assert.strictEqual(again.status, 0)
    assert.strictEqual(source.asked.length, asked, 'nothing\'s downloaded again')
    assert.deepStrictEqual(again.stdout.trim().split('\n').map(line => JSON.parse(line)), [{ received: models.TOTAL_BYTES, total: models.TOTAL_BYTES }, { done: true }])
  } finally {
    source.close()
    folder.remove()
  }
})

test('ensureModels does nothing when they\'re there, and downloads them otherwise, telling log about each file', { skip: NEEDS_MODELS }, async () => {
  const folder = tempFolder()
  const source = await mirror(MODELS)
  try {
    await models.ensureModels(MODELS, { download: false })
    const logged = []
    await models.ensureModels(folder.dir, { url: source.url, log: message => logged.push(message) })
    assert.deepStrictEqual(logged, models.FILES.map(file => `downloaded ${file.name}`))
    assert.ok(models.modelsStatus(folder.dir).complete)
  } finally {
    source.close()
    folder.remove()
  }
})
