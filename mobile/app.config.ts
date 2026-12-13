import { execFileSync } from 'node:child_process'
import type { ExpoConfig } from 'expo/config'
import igor from '../package.json'

// scripts/apk.sh sets it. Any other build is another app to Android, so both can be on one phone.
const release = process.env.IGOR_RELEASE === '1'
const commits = Number(execFileSync('git', ['rev-list', '--count', 'HEAD'], { encoding: 'utf8' }))

const font = (family: string, name: string, weight: number, folder: string) => ({
  path: `./node_modules/@expo-google-fonts/${family}/${folder}/${name}_${folder}.ttf`,
  weight,
})

const config: ExpoConfig = {
  name: release ? 'igor' : 'igor dev',
  slug: 'igor',
  scheme: 'igor',
  version: igor.version,
  platforms: ['android'],
  orientation: 'default',
  userInterfaceStyle: 'automatic',
  primaryColor: '#c56a3e',
  icon: './assets/icon.png',
  android: {
    package: release ? 'boo.igor.app' : 'boo.igor.app.dev',
    versionCode: commits,
    allowBackup: false, // the phone's key is in it
    predictiveBackGestureEnabled: true,
    adaptiveIcon: { foregroundImage: './assets/icon-front.png', monochromeImage: './assets/icon-mono.png', backgroundColor: '#2a2826' },
    blockedPermissions: ['SYSTEM_ALERT_WINDOW', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'CAMERA', 'USE_BIOMETRIC', 'USE_FINGERPRINT'].map((p) => `android.permission.${p}`),
  },
  plugins: [
    'expo-router',
    [
      'expo-font',
      {
        android: {
          fonts: [
            {
              fontFamily: 'Inter',
              fontDefinitions: [font('inter', 'Inter', 400, '400Regular'), font('inter', 'Inter', 500, '500Medium'), font('inter', 'Inter', 600, '600SemiBold')],
            },
            { fontFamily: 'Geist Mono', fontDefinitions: [font('geist-mono', 'GeistMono', 400, '400Regular')] },
          ],
        },
      },
    ],
    ['expo-splash-screen', { image: './assets/splash.png', imageWidth: 96, backgroundColor: '#fafaf9', dark: { image: './assets/splash.png', backgroundColor: '#131311' } }],
    ['expo-build-properties', { android: { usesCleartextTraffic: !release, enableMinifyInReleaseBuilds: true, enableShrinkResourcesInReleaseBuilds: true } }],
    'expo-sqlite',
    ['expo-audio', { enableBackgroundPlayback: false }],
    'expo-asset',
    'expo-image',
    'expo-web-browser',
    ['expo-sharing', { ios: { enabled: false }, android: { enabled: true, singleShareMimeTypes: ['*/*'], multipleShareMimeTypes: ['*/*'] } }],
  ],
  // Metro has its own aliases (metro.config.js); those of tsconfig.json are for types
  experiments: { reactCompiler: true, tsconfigPaths: false },
}

export default config
