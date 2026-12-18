const { readFile, writeFile } = require('node:fs/promises')
const { join } = require('node:path')
const { NtExecutable, NtExecutableResource, Data, Resource } = require('resedit')

// 使用本地资源编辑器写入当前构建的图标，Windows 普通用户无需创建符号链接。
module.exports = async function desktopBrand({ electronPlatformName, appOutDir, packager }) {
  if (electronPlatformName !== 'win32') return
  const { productFilename, productName, version } = packager.appInfo
  const target = join(appOutDir, productFilename + '.exe')
  const exe = NtExecutable.from(await readFile(target))
  const resources = NtExecutableResource.from(exe)
  const icon = Data.IconFile.from(await readFile(join(__dirname, '../src/assets/LOGO.ico')))
  const [group] = Resource.IconGroupEntry.fromEntries(resources.entries)
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, icon.icons.map(item => item.data))
  for (const info of Resource.VersionInfo.fromEntries(resources.entries)) {
    for (const lang of info.getAllLanguagesForStringValues()) {
      info.setStringValues(lang, {
        ProductName: productName, FileDescription: productName, InternalName: productFilename,
        OriginalFilename: productFilename + '.exe', CompanyName: '',
      })
      info.setFileVersion(version, lang.lang)
      info.setProductVersion(version, lang.lang)
    }
    info.outputToResourceEntries(resources.entries)
  }
  resources.outputResource(exe)
  await writeFile(target, Buffer.from(exe.generate()))
}
