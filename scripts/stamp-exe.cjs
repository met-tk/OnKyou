'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { NtExecutable, NtExecutableResource } = require('pe-library');
const { Data, Resource } = require('resedit');

module.exports = async function stamp(file, version) {
  const exe = NtExecutable.from(await fs.readFile(file), { ignoreCert: true });
  const resource = NtExecutableResource.from(exe);
  const icon = Data.IconFile.from(await fs.readFile(path.join(__dirname, '..', 'public', 'icon.ico')));
  const groups = Resource.IconGroupEntry.fromEntries(resource.entries);
  assert(groups.length);
  for (const group of groups) Resource.IconGroupEntry.replaceIconsForResource(resource.entries, group.id, group.lang, icon.icons.map(i => i.data));
  const versions = Resource.VersionInfo.fromEntries(resource.entries);
  assert(versions.length);
  for (const info of versions) {
    info.setFileVersion(...version.split('.').map(Number), 0, 1033);
    info.setProductVersion(...version.split('.').map(Number), 0, 1033);
    for (const language of info.getAllLanguagesForStringValues()) info.setStringValues(language, {
      CompanyName: 'OnKyou', FileDescription: '音境 OnKyou · 本地音声库', ProductName: '音境 OnKyou',
      InternalName: 'OnKyou', OriginalFilename: 'OnKyou.exe', FileVersion: version, ProductVersion: version,
      LegalCopyright: 'OnKyou contributors. Third-party licenses included.',
    });
    info.outputToResourceEntries(resource.entries);
  }
  resource.outputResource(exe);
  await fs.writeFile(file, Buffer.from(exe.generate()));
};
