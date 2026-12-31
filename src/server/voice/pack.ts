// The voice pack: the models and programs a call hears and speaks with. None of it is in igor. It's downloaded when the owner
// turns voice on (Settings → Voice), each file pinned to one version by its checksum, and deleted when they turn it off.
//
//   lib/node_modules/…        transcribe.cpp and what it needs, from npm (MIT)
//   words.gguf                Parakeet Unified: speech → text (NVIDIA Open Model License)
//   speech.gguf               Silero: is somebody speaking? (MIT)
//   pocket-tts, model…, voices/<id>.safetensors    Pocket TTS: text → speech (MIT; the weights and voices CC BY 4.0)
//   pack.json                 it's complete, and which version it is
//
// Another language is another pack: its own `words`, `model` and voices here, and its own words in speech.ts and hearing.ts.
import fs from 'node:fs'
import path from 'node:path'
import type { VoiceChoice } from '@shared/voice'
import { paths, writeAtomic } from '../config'
import { childEnv, run } from '../connectors/proc'
import { getProgram, type Program } from '../connectors/programs'
import { logger } from '../log'

const log = logger('voice')

interface PackFile extends Program {
  /** where it goes in the pack */
  to: string
  bytes: number
  /** an archive: what's in its one folder goes to `to` */
  unpack?: true
}

const npm = (name: string, version: string, bytes: number, hash: string): PackFile => ({
  name,
  from: 'npm',
  url: `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${version}.tgz`,
  sha: { algorithm: 'sha512', hash },
  to: `lib/node_modules/${name}`,
  bytes,
  unpack: true,
})

const model = (name: string, repo: string, revision: string, file: string, to: string, bytes: number, hash: string): PackFile => ({
  name,
  from: 'Hugging Face',
  url: `https://huggingface.co/${repo}/resolve/${revision}/${file}`,
  sha: { algorithm: 'sha256', hash },
  to,
  bytes,
})

const pocket = (file: string, to: string, bytes: number, hash: string) =>
  model('the voice', 'kyutai/pocket-tts-without-voice-cloning', '0fc18535ef60b43603130f82832a2b6dbbe6b04b', `languages/english_2026-10/${file}`, to, bytes, hash)

/** Only voices whose licence allows any use (CC BY 4.0): Pocket has two more that are for non-commercial use. `id` is Kyutai's name, `spanish` the hash for its Spanish model (of the same size). */
// Kyutai's Alba is a man's voice, performed by Alba MacKenna, so it has another name here.
const VOICES: (VoiceChoice & { isMale: boolean; bytes: number; hash: string; spanish: string })[] = [
  {
    id: 'alba',
    name: 'Albert',
    isMale: true,
    bytes: 6_244_152,
    hash: '5850f417028fb2bf6de31e5e395e56ee7a21ac0e52ef31aebd4a6a2847d72e9c',
    spanish: '3054baa9d54a47667ff333a95f4d3ed9dc7d31ada1fe99cee334d2bb6f1a5029',
  },
  {
    id: 'vera',
    name: 'Vera',
    isMale: false,
    bytes: 6_686_520,
    hash: 'fe136ebb9c88b65803e73ab8fc04fcc7faaa5aa790559bdab3d2382826eea44a',
    spanish: '5c6000c09ee493cd14d84051c5e6f09ce0afd5907d9b79ff840d00636c335a56',
  },
  {
    id: 'jane',
    name: 'Jane',
    isMale: false,
    bytes: 7_325_496,
    hash: 'f802b7b0ce91578dc5448e1cdf4827695e64a34cc6b2f95989dc335082522887',
    spanish: 'a1f1c36c155e84da0bce58d635128059413e618324d47f9679aa012d8bdeb9a0',
  },
  {
    id: 'eve',
    name: 'Eve',
    isMale: false,
    bytes: 6_145_848,
    hash: '4444e6c2671a068ce385bba95fa6dd079e6432e51979ad1bfccd48d618363412',
    spanish: '034a2fb66ce02cb19a246f64d0f5a1c4a3a04688b067fa6ba3c7e61b5c15dab0',
  },
  {
    id: 'charles',
    name: 'Charles',
    isMale: true,
    bytes: 6_195_000,
    hash: '007c66f069aa3a564139974e5d4e1e1902ae95d91e76963bee64f4309a75cf8f',
    spanish: 'e3571dae96c2a1fdac148a1c474ae48f4b1fcd696dabbaa753d64514c294ef3c',
  },
  {
    id: 'paul',
    name: 'Paul',
    isMale: true,
    bytes: 6_833_976,
    hash: '940ebd4c051aec0a9f7802f5ba36f3265be68029f5ae01c4b1322d50cfb4e03d',
    spanish: 'f12174f23762f26ca8808bc438273c709d851cffebf3338ee1c7361233f881f1',
  },
  {
    id: 'george',
    name: 'George',
    isMale: true,
    bytes: 5_900_088,
    hash: '566330f66e20f95efd4fbea1e399e26dd84cf8e3ab1606e0114604e473dbc9fd',
    spanish: '8b5557373a1089c736b417871d64562b113a71d132b0b831c98cf4f0a391f4ce',
  },
  {
    id: 'michael',
    name: 'Michael',
    isMale: true,
    bytes: 7_128_888,
    hash: '9f6538650ed3b664ab847d05244f51f04db22ce7ea00e2b285f51d91d6308ce0',
    spanish: '3512b08d2594526394297c018ecf5cd78995adbae15160b71ce6f1cc2f75642a',
  },
]
export const voices: VoiceChoice[] = VOICES.map(({ id, name }) => ({ id, name }))

const FILES: PackFile[] = [
  // small and most likely to fail first, so that a problem shows before half a gigabyte is there
  npm('transcribe-cpp', '0.6.0', 63_766, 'b569b45b78be67a9a89aaf31115df4dd3743dad5027e0ece09e64167f0b75fff18990544ee7723624c05b58340ba282b4fbfee390429ecd3f903be952999f41d'),
  npm('@transcribe-cpp/darwin-arm64-metal', '0.6.0', 2_907_098, '4f485711efe8b317ba595916184c3241b0af5b2efcac9aef11afa22aebcf95d4afb96a1c0456fdee47ecec107e87cf3c9122e8bcbf84956fe52ae0b95089ba53'),
  npm('koffi', '3.5.1', 323_549, 'a429978e77f429059dd1bea65304223744607f90c1a8a8820c76bfcf134316e408393838d8664f49736884447f92fc193452b12d7985673e05aefef856c60e92'),
  npm('@koromix/koffi-darwin-arm64', '3.5.1', 514_563, 'cc6f8f784ce2d042955a637c750644f1260d9adae3f79b22d8b8398ea57e961ed0403778c532006b39324b68914c6306a577c5365bf30ba57c9ea343e6e71948'),
  {
    name: 'Pocket TTS',
    from: 'GitHub',
    url: 'https://github.com/kyutai-labs/pocket-tts/releases/download/v4.0.2/pocket-tts-4.0.1-aarch64-apple-darwin.tar.gz',
    sha: { algorithm: 'sha256', hash: '49136e651701f95d086f34de2c92e3708df884bd5c9607f3f56bfef786c77ba2' },
    to: 'pocket',
    bytes: 7_684_672,
    unpack: true,
  },
  model(
    'Silero',
    'handy-computer/silero-vad-v6.2-gguf',
    'a9b2d61c20ae4ddf3644edb34969e8185a485448',
    'silero-vad-v6.2-F32.gguf',
    'speech.gguf',
    1_241_056,
    '0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6',
  ),
  pocket('tokenizer.json', 'tokenizer.json', 245_020, 'f498428e1eafee50492f7be13dc9bfafcfc12e508cd0eb1b01c92ecd5d8c6687'),
  ...VOICES.map((v) => pocket(`embeddings/${v.id}.safetensors`, `voices/${v.id}.safetensors`, v.bytes, v.hash)),
  pocket('model.safetensors', 'model.safetensors', 219_029_196, '4c56cbd171c63e8a26ea61f5d48b8a0cd8f3c51f4652c0ab9a19bfcced8c931d'),
  model(
    'Parakeet Unified',
    'handy-computer/parakeet-unified-en-0.6b-gguf',
    '843b1b175ace04f5a89d379c79e2518c0d065b25',
    'parakeet-unified-en-0.6b-Q4_K_M.gguf',
    'words.gguf',
    477_274_496,
    'a8bf3de2b393bd14ead5a858c3748d5e3b07a20fdeabdd3b498fba4f463fa929',
  ),
]

/** goes up when FILES do: an older pack isn't used, and what's still right in it isn't fetched again */
const VERSION = 1
const spanishFile = (file: string, to: string, bytes: number, hash: string) =>
  model('Spanish voice', 'kyutai/pocket-tts-without-voice-cloning', '0fc18535ef60b43603130f82832a2b6dbbe6b04b', 'languages/spanish/' + file, to, bytes, hash)
export const bilingualFiles = [
  model(
    'Parakeet Ultra',
    'handy-computer/parakeet-ultra-gguf',
    '39eeb55181f0d354fd934f06e92fd8d5037fed8e',
    'parakeet-ultra-Q8_0.gguf',
    'words.gguf',
    740363168,
    '007a59761e9258779f189df396b50d12b83bb5b79e66df4b955c230d2f2a0a59',
  ),
  spanishFile('model.safetensors', 'model.safetensors', 219029196, 'c4988ff376692f2ab1e85b17350755b08f16e49c0b5f0de8b271efa9abd71de7'),
  spanishFile('tokenizer.json', 'tokenizer.json', 246610, '9ade09bbdc64ab2b59952b90773fa0890b780ece4fd5aef0d36a00c6ad5f0531'),
  ...VOICES.map((v) => spanishFile(`embeddings/${v.id}.safetensors`, `${v.id}.safetensors`, v.bytes, v.spanish)),
]
const speaksSpanish = (dir: string) => (v: { id: string }) => fs.existsSync(path.join(dir, `${v.id}.safetensors`))
/** An install from when Alba was the only one lacks the others. */
export const hasSpanishVoices = (dir: string) => VOICES.every(speaksSpanish(dir))
/** Who speaks Spanish: the chosen voice or, until its file is there, one like it. */
export function spanishVoice(id: string, dir: string): string {
  const here = VOICES.filter(speaksSpanish(dir))
  const isMale = VOICES.find((v) => v.id === id)?.isMale
  return (here.find((v) => v.id === id) ?? here.find((v) => v.isMale === isMale) ?? here[0] ?? VOICES[0]).id
}
export const bilingualSize = bilingualFiles.reduce((sum, f) => sum + f.bytes, 0)
export const SIZE = FILES.reduce((n, f) => n + f.bytes, 0)
export const packDir = path.join(paths.home, 'voice')
const DONE = 'pack.json'

/** why this machine can't, or null */
export function unsupported(platform = process.platform, arch = process.arch): string | null {
  if (platform !== 'darwin') return 'Calls need a Mac.'
  return arch === 'arm64' ? null : 'Calls need a Mac with Apple silicon (M1 or later).'
}

export function isHere(dir = packDir): boolean {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, DONE), 'utf8')).version === VERSION
  } catch {
    return false
  }
}

/** what a file that is in place was checked against, beside it: a pack that was cut off goes on where it was */
const mark = (dir: string, f: PackFile) => path.join(dir, 'have', f.sha.hash.slice(0, 16))

async function unpack(archive: string, to: string, signal?: AbortSignal) {
  const fresh = `${to}.new`
  fs.rmSync(fresh, { recursive: true, force: true })
  fs.mkdirSync(fresh, { recursive: true, mode: 0o700 })
  const r = await run('/usr/bin/tar', ['-xzf', archive, '-C', fresh, '--strip-components', '1'], { timeoutMs: 60_000, signal, env: childEnv() })
  if (r.code !== 0) throw new Error(`Couldn’t unpack ${path.basename(archive)}.`)
  fs.rmSync(to, { recursive: true, force: true })
  fs.renameSync(fresh, to)
}

export interface GetPack {
  dir?: string
  files?: PackFile[]
  signal?: AbortSignal
  progress?: (bytes: number) => void
  get?: typeof getProgram
}

/** Download what isn't there yet. Throws in words for the owner; what was fetched by then stays, for the next try. */
export async function getPack({ dir = packDir, files = FILES, signal, progress, get = getProgram }: GetPack = {}): Promise<void> {
  fs.mkdirSync(path.join(dir, 'have'), { recursive: true, mode: 0o700 })
  const missing = files.filter((f) => !fs.existsSync(mark(dir, f)) || !fs.existsSync(path.join(dir, f.to)))
  const need = missing.reduce((n, f) => n + f.bytes, 0)
  const { bavail, bsize } = fs.statfsSync(dir)
  // as much again as a few gigabytes: a Mac with a full disk is a worse problem than one without calls
  if (bavail * bsize < need + 2e9) throw new Error(`There isn’t enough free space: it needs ${Math.ceil((need + 2e9) / 1e9)} GB.`)
  let done = files.reduce((n, f) => n + f.bytes, 0) - need
  progress?.(done)
  for (const f of missing) {
    if (signal?.aborted) throw new Error('Stopped.')
    const to = path.join(dir, f.to)
    const file = f.unpack ? path.join(dir, 'archives', path.basename(f.url)) : to
    await get(f, file, { signal, progress: (part) => progress?.(done + Math.round((part ?? 0) * f.bytes)) })
    if (f.unpack) {
      await unpack(file, to, signal)
      fs.rmSync(file, { force: true })
    }
    fs.writeFileSync(mark(dir, f), f.url)
    done += f.bytes
    progress?.(done)
  }
  fs.rmSync(path.join(dir, 'archives'), { recursive: true, force: true })
  writeAtomic(path.join(dir, DONE), JSON.stringify({ version: VERSION }))
  log.info(`the voice pack is here (${Math.round(SIZE / 1e6)} MB)`)
}

export function removePack(dir = packDir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

/** Pocket's own settings for this model (english_2026-10), with its files in the pack instead of on the internet. */
export const pocketConfig = (dir = packDir) => `weights_path: ${JSON.stringify(path.join(dir, 'model.safetensors'))}
weights_path_without_voice_cloning: ${JSON.stringify(path.join(dir, 'model.safetensors'))}
default_temperature: 0.3
replace_characters: { '’': "'", '‘': "'", '“': '"', '”': '"' }
flow_lm:
  insert_bos_before_voice: true
  dtype: float32
  flow: { depth: 6, dim: 512 }
  transformer: { d_model: 1024, hidden_scale: 4, max_period: 10000, num_heads: 16, num_layers: 6 }
  lookup_table: { dim: 1024, n_bins: 4000, tokenizer: tokenizers, tokenizer_path: ${JSON.stringify(path.join(dir, 'tokenizer.json'))} }
mimi:
  dtype: float32
  sample_rate: 24000
  inner_dim: 32
  outer_dim: 512
  channels: 1
  frame_rate: 12.5
  seanet:
    dimension: 512
    channels: 1
    n_filters: 64
    n_residual_layers: 1
    ratios: [6, 5, 4]
    kernel_size: 7
    residual_kernel_size: 3
    last_kernel_size: 3
    dilation_base: 2
    pad_mode: constant
    compress: 2
  transformer: { d_model: 512, num_heads: 8, num_layers: 2, layer_scale: 0.01, context: 250, dim_feedforward: 2048, input_dimension: 512, output_dimensions: [512] }
  quantizer: { dimension: 32, output_dimension: 512 }
`
