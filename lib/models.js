// the genre models: Discogs-EffNet, by the Music Technology Group of Universitat Pompeu Fabra (https://essentia.upf.edu/models.html), which scores Discogs' 400 most common music styles, and its classifier of whether music has a voice in it or is instrumental
//
// they're licensed separately from this tool (CC BY-NC-ND 4.0, see LICENSE.txt beside them once downloaded), so they aren't included in it: they're downloaded from UPF (or a mirror of its models folder) the first time they're needed, into a folder of their own, and checked against their hashes, except for their license
//
// several processes can download into the same folder at once: each writes to a temporary file of its own, and a file another one's finished is kept; a temporary file left by one that was stopped while writing it is removed later
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { setTimeout: wait } = require('timers/promises')

const MODELS_URL = 'https://essentia.upf.edu/models'
const STYLE_MODEL = 'discogs-effnet-bsdynamic-1'
const INSTRUMENTAL_MODEL = 'voice_instrumental-discogs-effnet-1'
const FILES = [
  { name: `${STYLE_MODEL}.onnx`, url: `music-style-classification/discogs-effnet/${STYLE_MODEL}.onnx`, bytes: 18027718, sha256: 'a280825b334797cf677939db8cd5762c0392aedd0ca6415dbc1cd083f045e43c' },
  { name: `${STYLE_MODEL}.json`, url: `music-style-classification/discogs-effnet/${STYLE_MODEL}.json`, bytes: 14995, sha256: '1e140159496f7f932e4267b478e246bd60fbd526a7a67d3e12684a2978916420' },
  { name: `${INSTRUMENTAL_MODEL}.onnx`, url: `classification-heads/voice_instrumental/${INSTRUMENTAL_MODEL}.onnx`, bytes: 514114, sha256: '20155e4c439714b0c45c08644b73c8e12d9dccb173bd4ab9934bf1e5aee837ca' },
  { name: 'LICENSE.txt', url: 'LICENSE', bytes: 69392 }
]
const TOTAL_BYTES = FILES.reduce((sum, file) => sum + file.bytes, 0)
const MAX_LICENSE_BYTES = 1024 * 1024
const ATTEMPTS = 3 // how many times a download is tried
const ABANDONED = 10 * 60 * 1000 // ms after which a download's temporary file that's still there was abandoned

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex')

// a download's temporary file: the file's name, then its process's pid and a random part
const temporaryFile = (target) => `${target}.${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`
const isTemporary = (name) => FILES.some(file => name.startsWith(file.name) && /^\.\d+-[0-9a-f]{8}\.tmp$/.test(name.slice(file.name.length)))

// removes downloads' temporary files that were abandoned in `dir`, such as when their process was stopped while writing one
function removeAbandoned (dir) {
  let names = []
  try {
    names = fs.readdirSync(dir).filter(isTemporary)
  } catch (error) {} // (it's only tidying up)
  for (const name of names) {
    const file = path.join(dir, name)
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > ABANDONED) fs.rmSync(file, { force: true })
    } catch (error) {} // (another process may have removed it first)
  }
}

// where the models are kept unless told otherwise: $AUDIO_METADATA_GUESSER_MODELS, or a folder in the os's cache folder
function defaultModelsDir () {
  if (process.env.AUDIO_METADATA_GUESSER_MODELS) return path.resolve(process.env.AUDIO_METADATA_GUESSER_MODELS)
  const home = os.homedir()
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'audio-metadata-guesser', 'models')
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Caches', 'audio-metadata-guesser', 'models')
  return path.join(process.env.XDG_CACHE_HOME || path.join(home, '.cache'), 'audio-metadata-guesser', 'models')
}

// where the models are downloaded from unless told otherwise: $AUDIO_METADATA_GUESSER_MODELS_URL, or UPF's models folder
const defaultModelsUrl = () => process.env.AUDIO_METADATA_GUESSER_MODELS_URL || MODELS_URL

const isComplete = (dir, { name, sha256: expected }) => {
  const file = path.join(dir, name)
  return fs.existsSync(file) && (!expected || sha256(fs.readFileSync(file)) === expected)
}

// the model files missing from `dir`, or that aren't the expected files
const missingModels = (dir) => FILES.filter(file => !isComplete(dir, file))

// whether the models are in `dir`: { dir, complete, missing (the files' names) }
function modelsStatus (dir) {
  const missing = missingModels(dir).map(file => file.name)
  return { dir, complete: !missing.length, missing }
}

// the data at `source`, read until there's more than `most` bytes of it; read (size) is told how many bytes have been read, as they are
async function request (source, most, read) {
  const response = await fetch(source)
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { final: response.status < 500 })
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    chunks.push(chunk)
    size += chunk.length
    if (size > most) break
    read(size)
  }
  return Buffer.concat(chunks)
}

// a model file's data, downloaded from `source`, and tried again if the connection or the server fails
async function download (file, source, { log, read }) {
  const most = file.sha256 ? file.bytes : MAX_LICENSE_BYTES
  let data = null
  for (let attempt = 1; !data; attempt++) {
    try {
      data = await request(source, most, read)
    } catch (error) {
      const why = error.cause?.message || error.cause?.code || error.message // (why fetch failed is in its error's cause)
      if (error.final || attempt === ATTEMPTS) throw new Error(`Failed to download ${file.name} from ${source}: ${why}`, { cause: error })
      log(`couldn't download ${file.name} (${why}), trying again`)
      await wait(attempt * 1000)
    }
  }
  if (data.length > most) throw new Error(`Downloaded ${file.name} from ${source}, but it isn't the expected file (it's over ${most} bytes)`)
  if (file.sha256 && sha256(data) !== file.sha256) throw new Error(`Downloaded ${file.name} from ${source}, but it isn't the expected file (sha256 ${sha256(data)})`)
  return data
}

// downloads the model files missing from `dir` from `url`; log (message) is told about each, and each time one's tried again, and progress ({ received, total }) how many bytes of the models are there so far, as they're downloaded
async function fetchModels (dir, { url = defaultModelsUrl(), log = () => {}, progress = () => {} } = {}) {
  fs.mkdirSync(dir, { recursive: true })
  removeAbandoned(dir)
  const missing = missingModels(dir)
  let received = TOTAL_BYTES - missing.reduce((sum, file) => sum + file.bytes, 0)
  progress({ received, total: TOTAL_BYTES })
  for (const file of missing) {
    const target = path.join(dir, file.name)
    let lastReported = 0
    const read = (size) => {
      if (size - lastReported < 256 * 1024) return
      lastReported = size
      progress({ received: received + Math.min(size, file.bytes), total: TOTAL_BYTES })
    }
    const data = await download(file, `${url.replace(/\/$/, '')}/${file.url}`, { log, read })
    if (!isComplete(dir, file)) { // (another process may have finished it meanwhile)
      const temporary = temporaryFile(target)
      try {
        fs.writeFileSync(temporary, data)
        fs.renameSync(temporary, target) // (only complete downloads are kept)
      } catch (error) {
        fs.rmSync(temporary, { force: true })
        if (!isComplete(dir, file)) throw error // (another process may have finished it as this failed)
      }
    }
    received += file.bytes // (its expected size, so this adds up to the total)
    progress({ received, total: TOTAL_BYTES })
    log(`downloaded ${file.name}`)
  }
}

// makes sure the models are in `dir`, downloading them if `download` allows it (and removing temporary files abandoned there by earlier downloads)
async function ensureModels (dir, { download = true, url, log } = {}) {
  const missing = missingModels(dir)
  if (!missing.length) {
    removeAbandoned(dir)
    return
  }
  if (!download) throw new Error(`The genre models aren't in ${dir} (missing ${missing.map(file => file.name).join(', ')}). Run \`audio-metadata-guesser models fetch\` to download them.`)
  await fetchModels(dir, { url, log })
}

module.exports = { FILES, TOTAL_BYTES, STYLE_MODEL, INSTRUMENTAL_MODEL, defaultModelsDir, defaultModelsUrl, missingModels, modelsStatus, fetchModels, ensureModels }
