// Files between igor and this phone: the ones the person gives (@client/kept), and the ones in a chat.
import { Directory, File, Paths } from 'expo-file-system'
import { openSettings } from 'expo-linking'
import { shareAsync } from 'expo-sharing'
import { createContext } from 'react'
import { PermissionsAndroid } from 'react-native'
import { api, newId } from '@client/api'
import { host } from '@client/host'
import { here, type KeptFile } from '@client/kept'
import { send } from '@client/send'
import { Files } from '../modules/phone'
import { say } from './toast'

/** null: it couldn’t be read */
type Copied = Awaited<ReturnType<typeof Files.keep>> | null

/** Copies of what's there, the app's own until igor has them. They are made one after the other: a big photo takes a moment. */
export function copy(given: { uri: string; name?: string }[]): Promise<Copied>[] {
  let before: Promise<unknown> = Promise.resolve()
  return given.map(({ uri, name }) => {
    const copied = before.then(() => Files.keep(uri, name)).catch(() => null)
    before = copied
    return copied
  })
}

/** Hands over the ones that can go to igor, each as soon as it's there. What's wrong with the others is said. */
export async function asKept(copies: (Copied | Promise<Copied>)[], onKept: (file: KeptFile) => void) {
  const tooBig: string[] = []
  let isLost = false
  for (const copy of copies) {
    const got = await copy
    if (!got) isLost = true
    else if (!got.uri) tooBig.push(got.name)
    else onKept({ ...got, uri: got.uri, id: newId() })
  }
  if (isLost) say('Couldn’t get that file.')
  if (tooBig.length) say(tooBig.length === 1 ? `${tooBig[0]} is over 25 MB.` : `${tooBig.length} files are over 25 MB.`)
}

/** Whether the camera may be used; asks, and leads to the phone's settings once Android doesn't ask any more. */
export async function mayUseCamera() {
  const answer = await PermissionsAndroid.request('android.permission.CAMERA')
  if (answer === 'never_ask_again') say('The camera is off for igor.', { label: 'Settings', onPress: () => void openSettings() })
  return answer === 'granted'
}

const FROM = {
  camera: async () => {
    if (!(await mayUseCamera())) return []
    const uri = await Files.photo()
    return uri ? [{ uri, name: 'Photo.jpg' }] : []
  },
  photos: () => Files.photos(),
  files: async () => (await File.pickFileAsync({ multipleFiles: true })).result?.map((f) => ({ uri: f.uri })),
}

/** What the person picks or takes a photo of. */
export async function pick(from: keyof typeof FROM, onKept: (file: KeptFile) => void) {
  await asKept(copy((await FROM[from]().catch(() => say('Couldn’t open that.'))) ?? []), onKept)
}

/** The photo the person took while Android ended the app to have room for the camera. */
export async function leftPhoto(onKept: (file: KeptFile) => void) {
  const { uri, size } = new File(Paths.cache, 'photo.jpg')
  if (size) await asKept(copy([{ uri, name: 'Photo.jpg' }]), onKept)
}

// ---- a file in a chat -----------------------------------------------------------------------------

/** `src`: where it is, at igor or on this phone */
export interface ChatFile {
  src: string
  name: string
}

/** What a finger held on a file does. */
export const Hold = createContext<((file: ChatFile) => void) | null>(null)

/** Where this phone has igor's file, if it was sent from here. */
export function nearby(src: string): string | undefined {
  const at = api.fileUrl('')
  return src.startsWith(at) ? here.get(src.slice(at.length)) : undefined
}

/** It on this phone: igor's is fetched once. */
async function local({ src, name }: ChatFile): Promise<File> {
  const uri = src.startsWith('file:') ? src : nearby(src)
  if (uri) return new File(uri)
  const path = src.replace(host.address, '')
  const folder = new Directory(Paths.cache, 'files', path.replace(/\W+/g, '_'))
  const file = new File(folder, name.replaceAll('/', '_'))
  if (file.exists) return file
  // not downloadFileAsync: it goes wherever a redirect leads, and takes along what lets this phone in
  const res = await send(path)
  if (!res.ok || !res.body) throw new Error(`${res.status}`)
  folder.create({ idempotent: true, intermediates: true })
  const part = new File(folder, 'part')
  part.create({ overwrite: true })
  await res.body.pipeTo(part.writableStream())
  await part.move(file)
  return file
}

/** Android doesn't see what a file is when its name has a space or an accent. */
const kindOf = (file: File) => new File(Paths.cache, `file${file.extension}`).type || undefined

const withLocal = (what: (file: File, name: string) => Promise<unknown>) => async (f: ChatFile) => {
  try {
    await what(await local(f), f.name)
  } catch {
    host.error(`Couldn’t get ${f.name}`)
  }
}
export const shareFile = withLocal((file) => shareAsync(file.uri, { mimeType: kindOf(file) }))
/** In the app for its kind. Without one it can be shared. */
export const openFile = withLocal(async (file) => {
  const kind = { mimeType: kindOf(file) }
  await ((await file.canPreview(kind)) ? file.preview(kind) : shareAsync(file.uri, kind))
})
export const saveFile = withLocal(async (file, name) => {
  if (await Files.save(file.uri, name, kindOf(file) ?? 'application/octet-stream')) say('Saved')
  else await shareAsync(file.uri, { mimeType: kindOf(file) })
})
