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
    fs.writeFileSync(path.join(folder.dir, `${models.STYLE_MODEL}.json`), 'not the styles')
    const { status, stdout } = await run(['models', 'status', '--models-dir', folder.dir])
    assert.strictEqual(status, 0)
    assert.deepStrictEqual(JSON.parse(stdout), { dir: folder.dir, complete: false, missing: models.FILES.map(file => file.name) })
  } finally {
    folder.remove()
  }
})

test('a download that isn\'t the expected file, goes on past its size, or isn\'t there, fails, and nothing\'s kept', async () => {
  const folder = tempFolder()
  const wrong = await mirror(folder.dir, { wrong: true })
  const endless = await mirror(folder.dir, { endless: true })
  const empty = await mirror(path.join(folder.dir, 'nothing'))
  try {
    const mismatched = await run(['models', 'fetch', '--models-dir', folder.dir, '--models-url', wrong.url])
    assert.strictEqual(mismatched.status, 1)
    assert.match(mismatched.stderr, /isn't the expected file \(sha256 [0-9a-f]+\)/)
    const tooLong = await run(['models', 'fetch', '--models-dir', folder.dir, '--models-url', endless.url])
    assert.strictEqual(tooLong.status, 1)
    assert.match(tooLong.stderr, new RegExp(`isn't the expected file \\(it's over ${models.FILES[0].bytes} bytes\\)`))
    const missing = await run(['models', 'fetch', '--models-dir', folder.dir, '--models-url', `${empty.url}/`])
    assert.strictEqual(missing.status, 1)
    assert.match(missing.stderr, /HTTP 404/)
    assert.deepStrictEqual(empty.asked, [`/models/${models.FILES[0].url}`], 'it\'s asked for once, and a url ending in / is joined without another')
    assert.deepStrictEqual(fs.readdirSync(folder.dir), [])
  } finally {
    wrong.close()
    endless.close()
    empty.close()
    folder.remove()
  }
})

test('a download that keeps failing says which file it was, where from, and why', async () => {
  const folder = tempFolder()
  const gone = await mirror(folder.dir)
  gone.close()
  const failing = await mirror(folder.dir, { failures: Infinity })
  try {
    await Promise.all([gone, failing].map(async source => {
      const { status, stderr } = await run(['models', 'fetch', '--models-dir', folder.dir, '--models-url', source.url])
      assert.strictEqual(status, 1)
      const [message, why] = stderr.trim().split('\n').at(-1).split(`${source.url}/${models.FILES[0].url}: `)
      assert.strictEqual(message, `audio-metadata-guesser: Failed to download ${models.FILES[0].name} from `)
      assert.ok(why && !['fetch failed', 'terminated'].includes(why), stderr)
    }))
    assert.strictEqual(failing.asked.length, 3)
    assert.deepStrictEqual(fs.readdirSync(folder.dir), [])
  } finally {
    failing.close()
    folder.remove()
  }
})

test('a download that\'s cut off, or that the server has trouble with, is tried again', { skip: NEEDS_MODELS }, async () => {
  const folder = tempFolder()
  const source = await mirror(MODELS, { failures: 2 })
  try {
    const { status, stdout, stderr } = await run(['models', 'fetch', '--models-dir', folder.dir, '--models-url', source.url, '--progress'])
    assert.strictEqual(status, 0)
    assert.strictEqual(source.asked.length, models.FILES.length + 2)
    assert.strictEqual(stderr.match(/couldn't download discogs-effnet-bsdynamic-1\.onnx \(.+\), trying again/g).length, 2)
    const received = stdout.trim().split('\n').slice(0, -1).map(line => JSON.parse(line).received)
    assert.ok(received.every((bytes, i) => i === 0 || bytes >= received[i - 1]))
    assert.strictEqual(received.at(-1), models.TOTAL_BYTES)
    assert.ok(models.modelsStatus(folder.dir).complete)
  } finally {
    source.close()
    folder.remove()
  }
})

test('the models\' license is kept as it is, even if it\'s changed, unless it\'s far too long', { skip: NEEDS_MODELS }, async () => {
  const [updated, folder] = [tempFolder(), tempFolder()]
  for (const { name } of models.FILES) fs.copyFileSync(path.join(MODELS, name), path.join(updated.dir, name))
  const source = await mirror(updated.dir)
  try {
    const license = path.join(folder.dir, 'LICENSE.txt')
    const fetched = () => run(['models', 'fetch', '--models-dir', folder.dir, '--models-url', source.url, '--progress'])
    fs.writeFileSync(path.join(updated.dir, 'LICENSE.txt'), 'x'.repeat(2 * 1024 * 1024))
    const tooLong = await fetched()
    assert.strictEqual(tooLong.status, 1)
    assert.match(tooLong.stderr, /Downloaded LICENSE\.txt .* isn't the expected file \(it's over 1048576 bytes\)/)
    assert.ok(!fs.existsSync(license))
    fs.writeFileSync(path.join(updated.dir, 'LICENSE.txt'), 'a new license\n'.repeat(50000))
    const { status, stdout } = await fetched()
    assert.strictEqual(status, 0)
    assert.strictEqual(fs.readFileSync(license, 'utf8'), 'a new license\n'.repeat(50000))
    const received = stdout.trim().split('\n').map(line => JSON.parse(line).received).filter(Number.isFinite)
    assert.strictEqual(received.at(-1), models.TOTAL_BYTES)
    assert.ok(received.every(bytes => bytes <= models.TOTAL_BYTES))
    assert.ok(models.modelsStatus(folder.dir).complete)
  } finally {
    source.close()
    updated.remove()
    folder.remove()
  }
})

test('temporary files abandoned by downloads are removed, but not one being written, or anything else', async () => {
  const folder = tempFolder()
  const wrong = await mirror(folder.dir, { wrong: true })
  try {
    const file = (name) => path.join(folder.dir, name)
    const abandoned = file(`${models.FILES[0].name}.123-0123abcd.tmp`)
    const beingWritten = file(`${models.FILES[1].name}.456-89abcdef.tmp`)
    const others = [file('notes.123-0123abcd.tmp'), file(`${models.FILES[0].name}.tmp`)]
    const anHourAgo = new Date(Date.now() - 60 * 60 * 1000)
    for (const name of [abandoned, beingWritten, ...others]) fs.writeFileSync(name, 'part of a download')
    for (const name of [abandoned, ...others]) fs.utimesSync(name, anHourAgo, anHourAgo)
    await assert.rejects(models.fetchModels(folder.dir, { url: wrong.url }), /isn't the expected file/)
    assert.deepStrictEqual(fs.readdirSync(folder.dir).sort(), [beingWritten, ...others].map(name => path.basename(name)).sort())
  } finally {
    wrong.close()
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

test('ensureModels does nothing when they\'re there but tidy up, and downloads them otherwise, telling log about each file', { skip: NEEDS_MODELS }, async () => {
  const folder = tempFolder()
  const source = await mirror(MODELS)
  try {
    await models.ensureModels(MODELS, { download: false })
    const logged = []
    await models.ensureModels(folder.dir, { url: source.url, log: message => logged.push(message) })
    assert.deepStrictEqual(logged, models.FILES.map(file => `downloaded ${file.name}`))
    assert.ok(models.modelsStatus(folder.dir).complete)
    const abandoned = path.join(folder.dir, `${models.FILES[0].name}.123-0123abcd.tmp`)
    fs.writeFileSync(abandoned, 'part of a download')
    fs.utimesSync(abandoned, new Date(Date.now() - 60 * 60 * 1000), new Date(Date.now() - 60 * 60 * 1000))
    await models.ensureModels(folder.dir, { download: false })
    assert.ok(!fs.existsSync(abandoned))
  } finally {
    source.close()
    folder.remove()
  }
})
