// `audio-metadata-guesser serve`: analyzes one request after another from stdin, answering each on stdout, so a program analyzing many audio files starts it once (see README.md for the protocol)
//
// a request is a line of JSON, { id, task ('bpm' or 'genres'), sampleRate, bytes, top? }, then `bytes` bytes of mono 32-bit float little-endian pcm at `sampleRate` Hz; its answer is a line of JSON with the same id: { id, bpm }, { id, styles, instrumental }, or { id, error }
//
// what's sent after a request is read once it's been answered, so requests sent all at once don't fill memory
const { estimateBpm } = require('./bpm')
const { guessGenres } = require('./genres')
const { ensureModels } = require('./models')
const { toSamples } = require('./decode')

function serve ({ input = process.stdin, output = process.stdout, modelsDir, download = true, url }) {
  const chunks = [] // (what's been read but not yet taken, as it was read: they're joined once all of a request's line, or its pcm, is there)
  let length = 0 // (their bytes)
  let searched = 0 // (how many of those bytes are known not to end a line)
  let request = null // (the request whose pcm is being read)
  let unanswered = 0 // (requests taken but not yet answered)
  let working = Promise.resolve()
  let modelsFound = false // (they're looked for, and downloaded if need be, until they're found)
  const answer = (reply) => output.write(JSON.stringify(reply) + '\n')

  // the first `bytes` bytes of what's been read, taken out of it
  function read (bytes) {
    const all = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, length)
    chunks.length = 0
    if (all.length > bytes) chunks.push(all.subarray(bytes))
    length = all.length - bytes
    searched = 0
    return all.subarray(0, bytes)
  }

  // how many bytes the next line of what's been read is, with its \n, or 0 if it hasn't all been read yet
  function lineLength () {
    let offset = 0
    for (const chunk of chunks) {
      if (offset + chunk.length > searched) {
        const end = chunk.indexOf(10, Math.max(0, searched - offset)) // (\n)
        if (end >= 0) return offset + end + 1
      }
      offset += chunk.length
    }
    searched = length
    return 0
  }

  // what's been read so far, taken a request at a time
  function take () {
    for (;;) {
      if (!request) {
        const end = lineLength()
        if (!end) return
        const line = read(end).toString('utf8').trim()
        if (!line) continue
        request = parse(line)
        if (!request) {
          working = working.then(() => answer({ id: null, error: `the request isn't a JSON object: ${line.slice(0, 100)}` }))
          process.exitCode = 1
          input.destroy() // (where its pcm ends can't be known, so nothing after it can be read)
          return
        }
        if (!Number.isInteger(request.bytes) || request.bytes < 0) request.bytes = 0
      }
      if (length < request.bytes) return
      const samples = toSamples(read(request.bytes))
      const current = request
      request = null
      unanswered++
      working = working.then(() => analyze(current, samples)).then(reply => {
        answer(reply)
        if (!--unanswered) input.resume()
      })
    }
  }

  async function analyze ({ id, task, sampleRate, top }, samples) {
    try {
      if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error('sampleRate must be given, in Hz')
      if (task === 'bpm') return { id, bpm: estimateBpm(samples, sampleRate) }
      if (task === 'genres') {
        if (!modelsFound) await ensureModels(modelsDir, { download, url })
        modelsFound = true
        const heard = await guessGenres(samples, { sampleRate, modelsDir })
        return { id, styles: heard ? (Number.isInteger(top) && top > 0 ? heard.styles.slice(0, top) : heard.styles) : null, instrumental: heard?.instrumental ?? null }
      }
      throw new Error(`there's no task called ${JSON.stringify(task)} (it's "bpm" or "genres")`)
    } catch (error) {
      return { id, error: error.message }
    }
  }

  input.on('data', chunk => {
    chunks.push(chunk)
    length += chunk.length
    take()
    if (unanswered) input.pause() // (what's sent next is read once these are answered)
  })
  output.on('error', () => { // (such as when the program reading the answers has gone)
    process.exitCode = 1
    input.destroy()
  })
  return new Promise(resolve => input.on('close', () => working.then(resolve)))
}

// a request's line, as an object, or null if it isn't one
function parse (line) {
  try {
    const request = JSON.parse(line)
    if (request && typeof request === 'object' && !Array.isArray(request)) return request
  } catch {}
  return null
}

module.exports = { serve }
