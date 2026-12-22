// what the tests share: made-up audio, running the command line, and a stand-in for UPF's models folder
//
// the tests that need the genre models use them from the models folder ($AUDIO_METADATA_GUESSER_MODELS, or the os's cache folder), which `npm test` downloads them into first (see fetchModels.js), and are skipped when they aren't there
//
// the ones that decode audio files use ffmpeg from $FFMPEG_PATH, or ffmpeg-static's, or ffmpeg on the path, and are skipped without it
//
// in CI ($CI), none are skipped: the tests fail to start instead
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { spawn, spawnSync } = require('child_process')
const { defaultModelsDir, modelsStatus } = require('../lib/models')

const CI = Boolean(process.env.CI) && process.env.CI !== 'false'
const CLI = path.join(__dirname, '../bin/audio-metadata-guesser.js')
const MODELS = modelsStatus(defaultModelsDir()).complete ? defaultModelsDir() : null
const STATIC_FFMPEG = require('ffmpeg-static') // (where its ffmpeg would be, if npm ran its install script)
const FFMPEG = process.env.FFMPEG_PATH || (STATIC_FFMPEG && fs.existsSync(STATIC_FFMPEG) ? STATIC_FFMPEG : 'ffmpeg')
const HAS_FFMPEG = !spawnSync(FFMPEG, ['-version']).error
const NEEDS_MODELS = !MODELS && 'the genre models aren\'t in the models folder (`npm test` downloads them)'
const NEEDS_FFMPEG = !HAS_FFMPEG && 'ffmpeg wasn\'t found (set FFMPEG_PATH)'
if (CI && (NEEDS_MODELS || NEEDS_FFMPEG)) throw new Error(`every test has to run in CI, but ${NEEDS_MODELS || NEEDS_FFMPEG}`)

// `seconds` of clicks at `bpm`: a short burst of a decaying 1 kHz tone on each beat, louder on every fourth
function clicks (bpm, seconds, sampleRate = 44100) {
  const samples = new Float32Array(seconds * sampleRate)
  const beat = 60 / bpm * sampleRate
  for (let n = 0; n * beat < samples.length; n++) {
    const start = Math.round(n * beat)
    for (let i = 0; i < 0.05 * sampleRate && start + i < samples.length; i++) samples[start + i] = (n % 4 ? 0.5 : 1) * Math.sin(2 * Math.PI * 1000 * i / sampleRate) * Math.exp(-i / (0.01 * sampleRate))
  }
  return samples
}

const bytesOf = (samples) => Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)

// writes mono pcm to a 16-bit wav file
function writeWav (file, samples, sampleRate = 44100) {
  const data = Buffer.alloc(samples.length * 2)
  samples.forEach((sample, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32767), i * 2))
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // (pcm)
  header.writeUInt16LE(1, 22) // (mono)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  fs.writeFileSync(file, Buffer.concat([header, data]))
  return file
}

// an empty folder of its own, removed by remove()
function tempFolder () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-metadata-guesser-test-'))
  return { dir, remove: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

// runs the command line in the folder `cwd`, resolving with { status, stdout, stderr }; `input` is written to its stdin, and `env` added to its environment
function run (args, { input, env = {}, cwd } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, ...env } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', data => { stdout += data })
    child.stderr.on('data', data => { stderr += data })
    child.on('close', status => resolve({ status, stdout, stderr }))
    child.stdin.on('error', () => {}) // (it can stop reading before it's all written)
    child.stdin.end(input)
  })
}

// requests to `serve` as the bytes sent to it: each { pcm, ...the request's fields }, or a string sent as it is
function requestBytes (requests) {
  return Buffer.concat(requests.map(request => {
    if (typeof request === 'string') return Buffer.from(request)
    const { pcm, ...fields } = request
    return Buffer.concat([Buffer.from(JSON.stringify({ ...fields, bytes: pcm.byteLength }) + '\n'), bytesOf(pcm)])
  }))
}

// sends requests to `serve` (see requestBytes), resolving with { answers, status, stderr } once it's closed
function served (requests, args = []) {
  return run(['serve', ...args], { input: requestBytes(requests) }).then(({ status, stdout, stderr }) => ({ status, stderr, answers: stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) }))
}

// a stand-in for UPF's models folder, serving the files in `dir` by name, whatever folder it's asked for them in; or with `wrong`, the same text for every file; or with `endless`, data that never ends for every file; or with `failures`, that many failures first, by turns cutting off the file and answering HTTP 503: resolves with { url, asked (the paths asked for), close }
function mirror (dir, { wrong = false, endless = false, failures = 0 } = {}) {
  const asked = []
  const server = http.createServer((request, response) => {
    asked.push(request.url)
    if (wrong) return response.end('not a model')
    if (asked.length <= failures) {
      if (asked.length % 2 === 0) return response.writeHead(503).end()
      return response.writeHead(200, { 'content-length': 1024 * 1024 }).write(Buffer.alloc(1024), () => response.destroy())
    }
    if (endless) {
      const chunk = Buffer.alloc(64 * 1024)
      const send = () => {
        while (!response.destroyed) {
          if (!response.write(chunk)) return response.once('drain', send)
        }
      }
      return send()
    }
    const name = path.basename(request.url) === 'LICENSE' ? 'LICENSE.txt' : path.basename(request.url)
    const file = path.join(dir, name)
    if (!fs.existsSync(file)) return response.writeHead(404).end()
    response.end(fs.readFileSync(file))
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}/models`, asked, close: () => server.close() })))
}

module.exports = { CLI, MODELS, FFMPEG, NEEDS_MODELS, NEEDS_FFMPEG, clicks, bytesOf, writeWav, tempFolder, run, requestBytes, served, mirror }
