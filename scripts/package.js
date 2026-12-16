'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { zip } = require('./zip');
const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'extensions/vscode/package.json')));
const chromeManifest = JSON.parse(fs.readFileSync(path.join(root, 'extensions/chrome/manifest.json')));
const { version, chromeVersion } = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
if (!/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(version) ||
    manifest.version !== version || chromeManifest.version !== chromeVersion) {
  throw new Error('Extension versions must match version and chromeVersion in package.json.');
}

function files(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((entry) => {
    const filename = path.join(dir, entry.name);
    const name = prefix + entry.name;
    return entry.isDirectory() ? files(filename, name + '/') : [[name, fs.readFileSync(filename)]];
  });
}
fs.mkdirSync(dist, { recursive: true });
const release = process.argv[2] === '--marketplace';
if (release) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(process.argv[3] || '')) throw Error('Expected --marketplace X.Y.Z');
  manifest.version = process.argv[3];
  manifest.publisher = 'FlowRead';
}
const vsix = [
  ['[Content_Types].xml', '<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/><Default Extension="svg" ContentType="image/svg+xml"/><Default Extension="css" ContentType="text/css"/><Default Extension="json" ContentType="application/json"/><Default Extension="js" ContentType="application/javascript"/><Default Extension="md" ContentType="text/markdown"/><Default Extension="txt" ContentType="text/plain"/><Default Extension="vsixmanifest" ContentType="text/xml"/></Types>'],
  ['extension.vsixmanifest', `<?xml version="1.0" encoding="utf-8"?><PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011"><Metadata><Identity Language="en-US" Id="${manifest.name}" Version="${manifest.version}" Publisher="${manifest.publisher}"/><DisplayName>${manifest.displayName}</DisplayName><Description xml:space="preserve">${manifest.description}</Description><Tags>gemini,editor</Tags>${release ? "<GalleryFlags>Public</GalleryFlags>" : ""}<Categories>Other</Categories><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="${manifest.engines.vscode}"/><Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value=""/><Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value=""/><Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value=""/><Property Id="Microsoft.VisualStudio.Code.PreRelease" Value="false"/></Properties><Icon>extension/logo.png</Icon></Metadata><Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/><Assets><Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/logo.png" Addressable="true"/><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/><Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/><Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true"/></Assets></PackageManifest>`],
  ...files(path.join(root, 'extensions/vscode'), 'extension/'),
  ['extension/README.md', fs.readFileSync(path.join(root, 'README.md'))],
  ...fs.readdirSync(root).filter((name) => /^UPGRADE-.*\.md$/.test(name)).sort().map((name) => [`extension/${name}`, fs.readFileSync(path.join(root, name))]),
  ['extension/LICENSE.txt', fs.readFileSync(path.join(root, 'LICENSE'))]
];
if (release) {
  vsix.find(([name]) => name === 'extension/package.json')[1] = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
}
const vsixName = (release ? 'gemini-edit-' : 'gemini-edit-local-') + manifest.version + '.vsix';
fs.writeFileSync(path.join(dist, vsixName), zip(vsix));
if (!release) fs.writeFileSync(path.join(dist, `gemini-edit-chrome-${chromeManifest.version}.zip`), zip(files(path.join(root, 'extensions/chrome'))));
console.log('Built dist/' + vsixName + ' (' + manifest.publisher + '.' + manifest.name + ')');
if (!release) console.log(`Built dist/gemini-edit-chrome-${chromeManifest.version}.zip (unzip, then Load unpacked in Chrome)`);
