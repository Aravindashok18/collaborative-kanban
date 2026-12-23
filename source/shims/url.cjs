const real = require('REALURL');
module.exports = { ...real, fileURLToPath: () => '/browser-demo', pathToFileURL: (p) => new globalThis.URL('file://' + p) };
