import { execFileSync } from 'node:child_process'
import type { ExpoConfig } from 'expo/config'
import igor from '../package.json'

// scripts/apk.sh sets it. Any other build is another app to Android, so both can be on one phone.
const release = process.env.IGOR_RELEASE === '1'
const commits = Number(execFileSync('git', ['rev-list', '--count', 'HEAD'], { encoding: 'utf8' }))

const font = (file: string, weight: number) => ({ path: `./node_modules/@expo-google-fonts/${file}.ttf`, weight })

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
    allowBackup: false, // the sign-in is in it; modules/phone/android says the same for a move to another phone
    predictiveBackGestureEnabled: true,
    adaptiveIcon: { foregroundImage: './assets/icon-front.png', monochromeImage: './assets/icon-mono.png', backgroundColor: '#2a2826' },
    blockedPermissions: ['SYSTEM_ALERT_WINDOW', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'USE_BIOMETRIC', 'USE_FINGERPRINT'].map((p) => `android.permission.${p}`),
  },
  plugins: [
    // its list of routes crashes the app, and any web page can open it
    ['expo-router', { sitemap: false }],
    [
      'expo-font',
      {
        android: {
          fonts: [
            {
              fontFamily: 'Inter',
              fontDefinitions: [font('inter/400Regular/Inter_400Regular', 400), font('inter/500Medium/Inter_500Medium', 500), font('inter/600SemiBold/Inter_600SemiBold', 600)],
            },
            { fontFamily: 'Geist Mono', fontDefinitions: [font('geist-mono/400Regular/GeistMono_400Regular', 400)] },
          ],
        },
      },
    ],
    // src/entrance.tsx goes on from it
    ['expo-splash-screen', { image: './assets/splash-light.png', imageWidth: 96, backgroundColor: '#fafaf9', dark: { image: './assets/splash-dark.png', backgroundColor: '#131311' } }],
    ['expo-build-properties', { android: { minSdkVersion: 29, usesCleartextTraffic: !release, enableMinifyInReleaseBuilds: true, enableShrinkResourcesInReleaseBuilds: true } }],
    'expo-sqlite',
    ['expo-audio', { enableBackgroundPlayback: false }],
    'expo-asset',
    'expo-image',
    'expo-web-browser',
  ],
  // Metro has its own aliases (metro.config.js); those of tsconfig.json are for types
  experiments: { reactCompiler: true, tsconfigPaths: false },
}

export default config
