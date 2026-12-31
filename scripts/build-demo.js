'use strict';
// Copies the app's real interface into docs/app/ for the live preview on the
// website, so the site always shows the current design. docs/app/mock.js and
// phone.css are kept by hand (sample accounts, phone layout). Runs with every release build.

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const from = path.join(root, 'ui');
const to = path.join(root, 'docs', 'app');

function buildDemo() {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  // mock.js also changes between releases, so its address follows its contents. Line endings differ between computers.
  const mockId = require('crypto').createHash('sha1').update(fs.readFileSync(path.join(root, 'docs/app/mock.js'), 'utf8').replace(/\r\n/g, '\n')).digest('hex').slice(0, 8);
  fs.mkdirSync(to, { recursive: true });
  for (const f of ['app.js', 'format.js', 'styles.css', 'favicon.png', 'about-icon.png']) {
    fs.copyFileSync(path.join(from, f), path.join(to, f));
  }
  let html = fs.readFileSync(path.join(from, 'index.html'), 'utf8');
  const put = (find, text) => {
    if (html.split(find).length !== 2) throw new Error(`build-demo: expected one "${find}" in ui/index.html`);
    html = html.replace(find, () => text);
  };
  put('<html ', `<html data-version="${version}" `);
  put('</head>', '  <meta name="robots" content="noindex" />\n</head>');
  put('<script src="format.js">', `<script src="mock.js?v=${version}-${mockId}"></script>\n  <script src="format.js?v=${version}">`);
  put('<script src="app.js">', `<script src="app.js?v=${version}">`);
  put('<link rel="stylesheet" href="styles.css" />', `<link rel="stylesheet" href="styles.css?v=${version}" />\n  <link rel="stylesheet" href="phone.css?v=${version}" />`);
  fs.writeFileSync(path.join(to, 'index.html'), html);
  return version;
}

module.exports = { buildDemo };
if (require.main === module) console.log(`Website preview updated to v${buildDemo()}`);
