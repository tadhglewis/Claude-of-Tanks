// Puppeteer is only used by the tools in tools/. Skipping its browser download
// keeps a plain `npm ci` small on hosts that just build the game.
// To run those tools: npx puppeteer browsers install chrome
module.exports = { skipDownload: true };
