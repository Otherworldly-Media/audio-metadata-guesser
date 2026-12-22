🔊  **audio-metadata-guesser** [![npm](https://img.shields.io/npm/v/audio-metadata-guesser.svg)](https://www.npmjs.com/package/audio-metadata-guesser)

A command-line tool that estimates music's tempo and guesses its genres from its audio. It uses [Essentia](https://essentia.upf.edu) (through [essentia.js](https://github.com/MTG/essentia.js)) and the Discogs-EffNet models by the Music Technology Group of Universitat Pompeu Fabra, run with [ONNX Runtime](https://onnxruntime.ai).

It was written for the [Fanfare](https://github.com/Otherworldly-Media/Fanfare-Music-Player) music player, but it's a standalone program that anything can use.

## What it does

- **Tempo:** an estimate in beats per minute, from Essentia's [RhythmExtractor2013](https://essentia.upf.edu/reference/std_RhythmExtractor2013.html) beat tracker. Like any beat tracker, it can be off by half or double. Only the first two hours of longer audio are used.
- **Genres:** scores from 0 to 1 for each of the 400 Discogs music styles the model knows, named `Genre---Style` as Discogs names them (e.g. `Electronic---Synth-pop`). It also gives a score from 0 to 1 for how sure it is that the music is an instrumental.

## Requirements

- Node.js 22 or later
- [ffmpeg](https://ffmpeg.org), to analyze audio files. It isn't needed for raw PCM on stdin.

## Install

```bash
npm i -g audio-metadata-guesser
```

## Usage

```bash
audio-metadata-guesser bpm song.mp3
```

```bash
audio-metadata-guesser genres song.flac --top 3
```

```bash
audio-metadata-guesser analyze song.ogg --start 30
```

The output is JSON on stdout:

```json
{
  "bpm": 128.1,
  "styles": [
    { "name": "Electronic---House", "score": 0.612 },
    { "name": "Electronic---Deep House", "score": 0.403 },
    { "name": "Electronic---Tech House", "score": 0.251 }
  ],
  "instrumental": 0.874
}
```

`styles` and `instrumental` are `null` for audio too short to guess from (under about 2 seconds). `bpm` is `0` for audio with no tempo, or under 10 seconds of it.

### Commands

| Command | What it does |
| --- | --- |
| `bpm <file>` | Estimates the tempo |
| `genres <file>` | Guesses the styles and whether it's an instrumental |
| `analyze <file>` | Both |
| `serve` | Analyzes requests from stdin, one after another (see below) |
| `models fetch` | Downloads the genre models |
| `models status` | Prints whether the genre models are there, as JSON: `{ "dir", "complete", "missing" }` |
| `models path` | Prints where the genre models are kept |

`<file>` is decoded with ffmpeg. Use `-` instead to read mono 32-bit float little-endian PCM from stdin, which `--start` and `--duration` apply to as they do to a file. The answer is printed as soon as enough of it has been read, but the tool only exits when stdin closes.

### Options

| Option | Default | What it does |
| --- | --- | --- |
| `--start <seconds>` | `0` | Where in the audio to start |
| `--duration <seconds>` | `60` | How much of it to analyze (`0` for all of it) |
| `--sample-rate <hz>` | `44100` | The sample rate of PCM read from stdin |
| `--top <n>` | `5` | How many styles to list (`0` for all 400) |
| `--ffmpeg <path>` | `$FFMPEG_PATH`, or `ffmpeg` on the path | The ffmpeg to decode with |
| `--models-dir <path>` | `$AUDIO_METADATA_GUESSER_MODELS`, or a folder in the OS's cache folder | Where the genre models are kept |
| `--models-url <url>` | `$AUDIO_METADATA_GUESSER_MODELS_URL`, or UPF's models folder | Where to download the genre models from, such as a mirror of UPF's models folder |
| `--no-download` | | Fail instead of downloading the genre models if they're missing |
| `--progress` | | With `models fetch`, print how much has been downloaded as lines of JSON: `{ "received", "total" }` in bytes, then `{ "done": true }` |

A minute of audio is enough for both estimates. Starting about 30 seconds in skips most intros.

## Analyzing many files: `audio-metadata-guesser serve`

Starting the tool loads Essentia and the models, which takes a moment. A program analyzing many files can start `audio-metadata-guesser serve` once and send it one request after another on stdin.

Each request is:

1. A line of JSON: `{ "id": <anything>, "task": "bpm" | "genres", "sampleRate": <Hz>, "bytes": <n>, "top": <n, optional> }`
2. Then exactly `bytes` bytes of mono 32-bit float little-endian PCM at `sampleRate`

Each answer is a line of JSON on stdout, in the order the requests were sent, with the request's `id`:

- `{ "id": ..., "bpm": 128.07 }`
- `{ "id": ..., "styles": [{ "name": ..., "score": ... }, ...], "instrumental": 0.87 }`, with every style unless `top` was given
- `{ "id": ..., "error": "what went wrong" }`

Audio at any sample rate is resampled to what the analysis needs: 44,100 Hz for tempo and 16,000 Hz for genres. Sending it at those rates skips that step. A request that can't be done gets an error answer and the next one is read as usual. A header line that isn't a JSON object ends the session, since where its PCM ends can't be known. Requests can be sent before earlier ones are answered, but what's sent after a request is only read once it has been answered. The tool exits when stdin closes, once it has answered everything.

## The genre models

The models aren't part of this tool. The first time genres are asked for, the tool downloads them from Universitat Pompeu Fabra into the models folder and checks them against their SHA-256 hashes. `audio-metadata-guesser models fetch` downloads them ahead of time.

A program that uses this tool can control when the download happens: check with `models status`, run `models fetch --progress` when it suits, and pass `--no-download` to `serve` so analysis never downloads anything. Several processes can download into the same folder at once; each writes to its own temporary file, and a file another process has finished is kept.

Tempo estimates don't use the models.
