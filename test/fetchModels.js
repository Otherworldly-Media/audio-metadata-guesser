// downloads the genre models into the models folder before the tests run, if they aren't there yet, so the tests that need them run
//
// when they can't be downloaded (such as offline), the tests that need them are skipped
const { defaultModelsDir, ensureModels } = require('../lib/models')

ensureModels(defaultModelsDir(), { log: message => console.log(`audio-metadata-guesser tests: ${message}`) }).catch(error => console.warn(`audio-metadata-guesser tests: the genre models couldn't be downloaded, so the tests that need them will be skipped: ${error.message}`))
