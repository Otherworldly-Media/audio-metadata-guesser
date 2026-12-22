// audio files decoded to mono 32-bit float pcm with ffmpeg, and pcm read from a stream
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')

// `duration` seconds of an audio file's audio, from `start` seconds in, as mono pcm at `sampleRate` Hz; ffmpeg is $FFMPEG_PATH, or the one on the path, unless `ffmpeg` says which
function decodeFile (file, { sampleRate, start = 0, duration = 60, ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg' }) {
  return new Promise((resolve, reject) => {
    const input = fs.existsSync(file) ? path.resolve(file) : file // (ffmpeg takes what's before a colon in a relative path for a protocol)
    const args = ['-nostdin', '-v', 'error', '-ss', String(start), ...(duration ? ['-t', String(duration)] : []), '-i', input, '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', 'pipe:1']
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

// `length` samples of a stream's pcm, from the sample `first` on, as soon as they've been read
//
// the rest of the stream is read but not kept, so what's writing to it can finish
function readStream (stream, { first = 0, length = Infinity } = {}) {
  return new Promise((resolve, reject) => {
    const start = first * 4 // (in bytes, like the rest of these)
    const end = start + length * 4
    const chunks = []
    let size = 0
    let finished = false
    const finish = () => {
      if (!finished) resolve(toSamples(Buffer.concat(chunks)))
      finished = true
    }
    stream.on('data', chunk => {
      if (finished) return
      const wanted = chunk.subarray(Math.max(0, start - size), end - size)
      if (wanted.length) chunks.push(wanted)
      size += chunk.length
      if (size >= end) finish()
    })
    stream.on('end', finish)
    stream.on('error', reject)
  })
}

// 32-bit float little-endian samples in a buffer, as a Float32Array (copied, so it's aligned), with silence for any that aren't numbers
function toSamples (buffer) {
  const length = Math.floor(buffer.length / 4) * 4
  const samples = new Float32Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + length))
  for (let i = 0; i < samples.length; i++) if (!Number.isFinite(samples[i])) samples[i] = 0
  return samples
}

module.exports = { decodeFile, readStream, toSamples }
