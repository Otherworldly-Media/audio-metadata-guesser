## 1.0.1

- Fixed genre guesses failing with `std::bad_alloc` on audio longer than about 20 minutes.
- Fixed tempo estimates failing on audio longer than about 2 hours and 40 minutes.
- Fixed damaged audio, or PCM in the wrong format, being given made-up genres.
- Fixed relative paths with a colon, such as `2001: A Space Odyssey.mp3`, failing to decode.
- Fixed `serve` crashing on a request line that's JSON but not an object, such as `null`.
- Fixed `serve` crashing when the program reading its answers goes away.
- Fixed `serve` reading large requests very slowly.
- Fixed `serve` reading all of the requests sent to it at once into memory.
- Fixed the command line accepting arguments it has no use for, such as a second file, and a `--top` that isn't a whole number.
- Fixed empty options, such as `--duration ""`, being taken as 0.
- Fixed the command line analyzing audio before noticing a wrong option or missing genre models.
- Fixed `--start` and `--duration` being ignored for PCM on stdin.
- Fixed `--sample-rate 0` failing with an unclear error.
- Fixed a small memory leak in tempo estimates.
- Fixed model downloads giving up after a single failed connection.
- Fixed failed model downloads not saying why.
- Fixed model downloads failing if UPF updates the models' license or a file the tool doesn't use.
- Fixed model downloads reading past the expected file size, and leaving temporary files behind when interrupted.
- Made resampling about 6 times faster.
- Made `serve` stop rechecking the genre models before every request.
- Updated dependencies.

## 1.0.0

- Published initial version.
