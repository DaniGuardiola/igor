const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')
const { withUniwindConfig } = require('uniwind/metro')

const src = path.resolve(__dirname, '../src')
const ALIAS = { '@shared': path.join(src, 'shared'), '@client': path.join(src, 'client'), '@screens': path.join(src, 'screens'), '@ui': path.join(__dirname, 'src/ui') }

const config = getDefaultConfig(__dirname)
config.watchFolders = [...(config.watchFolders ?? []), src]
const base = config.resolver.resolveRequest
config.resolver.resolveRequest = (context, name, platform) => {
  const resolve = base ?? context.resolveRequest
  const [scope, ...rest] = name.split('/')
  if (ALIAS[scope]) return resolve(context, path.join(ALIAS[scope], ...rest), platform)
  // what igor's own code in ../src imports is this app's, never the web's: there is one React
  const ours = !name.startsWith('.') && context.originModulePath.startsWith(src + path.sep)
  return resolve(ours ? { ...context, originModulePath: path.join(__dirname, 'package.json') } : context, name, platform)
}
module.exports = withUniwindConfig(config, { cssEntryFile: './global.css', dtsFile: './uniwind-types.d.ts' })
