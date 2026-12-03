// `audio-metadata-guesser serve`: analyzes one request after another from stdin, answering each on stdout, so a program analyzing many audio files starts it once (see README.md for the protocol)
//
// a request is a line of JSON, { id, task ('bpm' or 'genres'), sampleRate, bytes, top? }, then `bytes` bytes of mono 32-bit float little-endian pcm at `sampleRate` Hz; its answer is a line of JSON with the same id: { id, bpm }, { id, styles, instrumental }, or { id, error }
const { estimateBpm } = require('./bpm')
const { guessGenres } = require('./genres')
const { ensureModels } = require('./models')
const { toSamples } = require('./decode')

function serve ({ input = process.stdin, output = process.stdout, modelsDir, download = true, url }) {
  let buffered = Buffer.alloc(0)
  let request = null // (the request whose pcm is being read)
  let working = Promise.resolve()
  const answer = (reply) => output.write(JSON.stringify(reply) + '\n')

  // what's been read so far, taken a request at a time
  function take () {
    for (;;) {
      if (!request) {
        const end = buffered.indexOf(10) // (\n)
        if (end < 0) return
        const line = buffered.subarray(0, end).toString('utf8').trim()
        buffered = buffered.subarray(end + 1)
        if (!line) continue
        try {
          request = JSON.parse(line)
        } catch (error) {
          working = working.then(() => answer({ id: null, error: `the request isn't JSON: ${line.slice(0, 100)}` }))
          process.exitCode = 1
          input.destroy() // (where its pcm ends can't be known, so nothing after it can be read)
          return
        }
        if (!Number.isInteger(request.bytes) || request.bytes < 0) request.bytes = 0
      }
      if (buffered.length < request.bytes) return
      const samples = toSamples(buffered.subarray(0, request.bytes))
      buffered = buffered.subarray(request.bytes)
      const current = request
      request = null
      working = working.then(() => analyze(current, samples)).then(answer)
    }
  }

  async function analyze ({ id, task, sampleRate, top }, samples) {
    try {
      if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error('sampleRate must be given, in Hz')
      if (task === 'bpm') return { id, bpm: estimateBpm(samples, sampleRate) }
      if (task === 'genres') {
        await ensureModels(modelsDir, { download, url })
        const heard = await guessGenres(samples, { sampleRate, modelsDir })
        return { id, styles: heard ? (Number.isInteger(top) && top > 0 ? heard.styles.slice(0, top) : heard.styles) : null, instrumental: heard?.instrumental ?? null }
      }
      throw new Error(`there's no task called ${JSON.stringify(task)} (it's "bpm" or "genres")`)
    } catch (error) {
      return { id, error: error.message }
    }
  }

  input.on('data', chunk => {
    buffered = buffered.length ? Buffer.concat([buffered, chunk]) : chunk
    take()
  })
  return new Promise(resolve => input.on('close', () => working.then(resolve)))
}

module.exports = { serve }
