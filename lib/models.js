// the genre models: Discogs-EffNet, by the Music Technology Group of Universitat Pompeu Fabra (https://essentia.upf.edu/models.html), which scores Discogs' 400 most common music styles, and its classifier of whether music has a voice in it or is instrumental
//
// they're licensed separately from this tool (CC BY-NC-ND 4.0, see LICENSE.txt beside them once downloaded), so they aren't included in it: they're downloaded from UPF (or a mirror of its models folder) the first time they're needed, into a folder of their own, and checked against their hashes
//
// several processes can download into the same folder at once: each writes to a temporary file of its own, and a file another one's finished is kept
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

const MODELS_URL = 'https://essentia.upf.edu/models'
const STYLE_MODEL = 'discogs-effnet-bsdynamic-1'
const INSTRUMENTAL_MODEL = 'voice_instrumental-discogs-effnet-1'
const FILES = [
  { name: `${STYLE_MODEL}.onnx`, url: `music-style-classification/discogs-effnet/${STYLE_MODEL}.onnx`, bytes: 18027718, sha256: 'a280825b334797cf677939db8cd5762c0392aedd0ca6415dbc1cd083f045e43c' },
  { name: `${STYLE_MODEL}.json`, url: `music-style-classification/discogs-effnet/${STYLE_MODEL}.json`, bytes: 14995, sha256: '1e140159496f7f932e4267b478e246bd60fbd526a7a67d3e12684a2978916420' },
  { name: `${INSTRUMENTAL_MODEL}.onnx`, url: `classification-heads/voice_instrumental/${INSTRUMENTAL_MODEL}.onnx`, bytes: 514114, sha256: '20155e4c439714b0c45c08644b73c8e12d9dccb173bd4ab9934bf1e5aee837ca' },
  { name: `${INSTRUMENTAL_MODEL}.json`, url: `classification-heads/voice_instrumental/${INSTRUMENTAL_MODEL}.json`, bytes: 2013, sha256: '43ac2c3b055dfaed20f6232e0f10636c287f1c5a6e5bd02c5585860031964c8f' },
  { name: 'LICENSE.txt', url: 'LICENSE', bytes: 69392, sha256: 'f0c076094cc08acb265ea3304ec522cf331917d19bdd271ed69f10ef174f3ea4' }
]
const TOTAL_BYTES = FILES.reduce((sum, file) => sum + file.bytes, 0)

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex')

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
  return fs.existsSync(file) && sha256(fs.readFileSync(file)) === expected
}

// the model files missing from `dir`, or that aren't the expected files
const missingModels = (dir) => FILES.filter(file => !isComplete(dir, file))

// whether the models are in `dir`: { dir, complete, missing (the files' names) }
function modelsStatus (dir) {
  const missing = missingModels(dir).map(file => file.name)
  return { dir, complete: !missing.length, missing }
}

// downloads the model files missing from `dir` from `url`; log (message) is told about each, and progress ({ received, total }) how many bytes of the models are there so far, as they're downloaded
async function fetchModels (dir, { url = defaultModelsUrl(), log = () => {}, progress = () => {} } = {}) {
  fs.mkdirSync(dir, { recursive: true })
  const missing = missingModels(dir)
  let received = TOTAL_BYTES - missing.reduce((sum, file) => sum + file.bytes, 0)
  progress({ received, total: TOTAL_BYTES })
  for (const file of missing) {
    const target = path.join(dir, file.name)
    const source = `${url.replace(/\/$/, '')}/${file.url}`
    const response = await fetch(source)
    if (!response.ok) throw new Error(`Failed to download ${file.name} from ${source}: HTTP ${response.status}`)
    const chunks = []
    let lastReported = 0
    for await (const chunk of response.body) {
      chunks.push(chunk)
      received += chunk.length
      if (received - lastReported >= 256 * 1024) {
        lastReported = received
        progress({ received, total: TOTAL_BYTES })
      }
    }
    const data = Buffer.concat(chunks)
    if (sha256(data) !== file.sha256) throw new Error(`Downloaded ${file.name} from ${source}, but it isn't the expected file (sha256 ${sha256(data)})`)
    if (!isComplete(dir, file)) { // (another process may have finished it meanwhile)
      const temporary = `${target}.${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`
      fs.writeFileSync(temporary, data)
      fs.renameSync(temporary, target) // (only complete downloads are kept)
    }
    progress({ received, total: TOTAL_BYTES })
    log(`downloaded ${file.name}`)
  }
}

// makes sure the models are in `dir`, downloading them if `download` allows it
async function ensureModels (dir, { download = true, url, log } = {}) {
  const missing = missingModels(dir)
  if (!missing.length) return
  if (!download) throw new Error(`The genre models aren't in ${dir} (missing ${missing.map(file => file.name).join(', ')}). Run \`audio-metadata-guesser models fetch\` to download them.`)
  await fetchModels(dir, { url, log })
}

module.exports = { FILES, TOTAL_BYTES, STYLE_MODEL, INSTRUMENTAL_MODEL, defaultModelsDir, defaultModelsUrl, missingModels, modelsStatus, fetchModels, ensureModels }
