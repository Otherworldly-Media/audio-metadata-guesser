#!/usr/bin/env node
// audio-metadata-guesser's command line (see README.md, or run it with --help)
const { parseArgs } = require('util')
const { version } = require('../package.json')

const HELP = `audio-metadata-guesser ${version}: estimates music's tempo, and guesses its genres, from its audio

usage:
  audio-metadata-guesser bpm <file>       its tempo, in beats per minute
  audio-metadata-guesser genres <file>    the music styles it sounds like, and whether it's an instrumental
  audio-metadata-guesser analyze <file>   both
  audio-metadata-guesser serve            analyzes requests from stdin, one after another (see README.md)
  audio-metadata-guesser models fetch     downloads the genre models
  audio-metadata-guesser models status    says whether the genre models are there, and which files are missing
  audio-metadata-guesser models path      prints where the genre models are kept

<file> is decoded with ffmpeg; - reads mono 32-bit float little-endian pcm from stdin instead

options:
  --start <seconds>        where in the file to start (default 0)
  --duration <seconds>     how much of it to analyze (default 60; 0 for all of it)
  --sample-rate <hz>       the rate of pcm read from stdin (default 44100)
  --top <n>                how many styles to list (default 5; 0 for all of them)
  --ffmpeg <path>          the ffmpeg to decode with (default $FFMPEG_PATH, or ffmpeg on the path)
  --models-dir <path>      where the genre models are kept (default $AUDIO_METADATA_GUESSER_MODELS, or a folder in the os's cache folder)
  --models-url <url>       where to download the genre models from (default $AUDIO_METADATA_GUESSER_MODELS_URL, or UPF's models folder)
  --no-download            fail rather than download the genre models if they're missing
  --progress               with models fetch, print how much has been downloaded as it goes, as lines of JSON
  -h, --help               this help
  -v, --version            the version

the output is JSON, on stdout`

async function main () {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      start: { type: 'string', default: '0' },
      duration: { type: 'string', default: '60' },
      'sample-rate': { type: 'string', default: '44100' },
      top: { type: 'string', default: '5' },
      ffmpeg: { type: 'string' },
      'models-dir': { type: 'string' },
      'models-url': { type: 'string' },
      'no-download': { type: 'boolean', default: false },
      progress: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false }
    }
  })
  if (values.version) return console.log(version)
  const [command, argument] = positionals
  if (values.help || !command) return console.log(HELP)

  const { defaultModelsDir, defaultModelsUrl, fetchModels, modelsStatus } = require('../lib/models')
  const modelsDir = values['models-dir'] ? require('path').resolve(values['models-dir']) : defaultModelsDir()
  const download = !values['no-download']
  const url = values['models-url'] || defaultModelsUrl()
  const log = (message) => console.error(`audio-metadata-guesser: ${message}`)

  if (command === 'serve') return require('../lib/serve').serve({ modelsDir, download, url })
  if (command === 'models') {
    if (argument === 'path') return console.log(modelsDir)
    if (argument === 'status') return console.log(JSON.stringify(modelsStatus(modelsDir)))
    if (argument === 'fetch') {
      const progress = values.progress ? ({ received, total }) => console.log(JSON.stringify({ received, total })) : undefined
      await fetchModels(modelsDir, { url, log, progress })
      if (values.progress) console.log(JSON.stringify({ done: true }))
      return
    }
    throw new Error('models takes fetch, status, or path')
  }
  if (!['bpm', 'genres', 'analyze'].includes(command)) throw new Error(`there's no command called ${command}; see audio-metadata-guesser --help`)
  if (!argument) throw new Error(`${command} needs a file to analyze, or - for pcm on stdin`)

  const number = (name) => {
    const value = Number(values[name])
    if (!Number.isFinite(value) || value < 0) throw new Error(`--${name} must be a number, 0 or more`)
    return value
  }
  const { decodeFile, readStream } = require('../lib/decode')
  const { estimateBpm, SAMPLE_RATE: BPM_RATE } = require('../lib/bpm')
  const { guessGenres, SAMPLE_RATE: GENRE_RATE } = require('../lib/genres')
  const { ensureModels } = require('../lib/models')
  const fromStdin = argument === '-'
  const stdin = fromStdin ? await readStream(process.stdin) : null
  const audio = (sampleRate) => fromStdin ? { samples: stdin, sampleRate: number('sample-rate') } : decodeFile(argument, { sampleRate, start: number('start'), duration: number('duration'), ffmpeg: values.ffmpeg }).then(samples => ({ samples, sampleRate }))

  const result = {}
  if (command !== 'genres') {
    const { samples, sampleRate } = await audio(BPM_RATE)
    result.bpm = Math.round(estimateBpm(samples, sampleRate) * 10) / 10
  }
  if (command !== 'bpm') {
    await ensureModels(modelsDir, { download, url, log })
    const { samples, sampleRate } = await audio(GENRE_RATE)
    const heard = await guessGenres(samples, { sampleRate, modelsDir })
    const top = number('top')
    result.styles = heard ? (top ? heard.styles.slice(0, top) : heard.styles).map(({ name, score }) => ({ name, score: Math.round(score * 1000) / 1000 })) : null
    result.instrumental = heard ? Math.round(heard.instrumental * 1000) / 1000 : null
  }
  console.log(JSON.stringify(result, null, 2))
}

main().catch(error => {
  console.error(`audio-metadata-guesser: ${error.message}`)
  process.exitCode = 1
})
