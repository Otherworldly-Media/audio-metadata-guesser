// audio files decoded to mono 32-bit float pcm with ffmpeg, and pcm read from a stream
const { spawn } = require('child_process')

// `duration` seconds of an audio file's audio, from `start` seconds in, as mono pcm at `sampleRate` Hz; ffmpeg is $FFMPEG_PATH, or the one on the path, unless `ffmpeg` says which
function decodeFile (file, { sampleRate, start = 0, duration = 60, ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg' }) {
  return new Promise((resolve, reject) => {
    const args = ['-nostdin', '-v', 'error', '-ss', String(start), ...(duration ? ['-t', String(duration)] : []), '-i', file, '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', 'pipe:1']
    const child = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const chunks = []
    let stderr = ''
    child.stdout.on('data', chunk => chunks.push(chunk))
    child.stderr.on('data', data => { stderr += data })
    child.on('error', error => reject(error.code === 'ENOENT' ? new Error(`ffmpeg wasn't found (${ffmpeg}); install it, or say where it is with --ffmpeg or $FFMPEG_PATH`) : error))
    child.on('close', code => {
      if (code !== 0) return reject(new Error(`ffmpeg couldn't decode ${file} (exit code ${code}): ${stderr.trim()}`))
      resolve(toSamples(Buffer.concat(chunks)))
    })
  })
}

// everything a stream gives, as pcm
async function readStream (stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return toSamples(Buffer.concat(chunks))
}

// 32-bit float little-endian samples in a buffer, as a Float32Array (copied, so it's aligned)
function toSamples (buffer) {
  const length = Math.floor(buffer.length / 4) * 4
  return new Float32Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + length))
}

module.exports = { decodeFile, readStream, toSamples }
