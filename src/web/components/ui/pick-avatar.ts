import { host } from '@client/host'

const SIZE = 256

/** The middle square of a picture, small, as a data: URL. */
async function square(file: File): Promise<string> {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const s = Math.min(img.naturalWidth, img.naturalHeight)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = SIZE
    canvas.getContext('2d')!.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, SIZE, SIZE)
    return canvas.toDataURL('image/jpeg', 0.88)
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** A picture for an assistant, cut to a square, as a data: URL; null when they don't pick one. */
export const pickAvatar = () =>
  new Promise<string | null>((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/*'
    input.hidden = true
    const done = (picture: string | null) => {
      input.remove()
      resolve(picture)
    }
    input.oncancel = () => done(null)
    input.onchange = () =>
      void square(input.files![0]!).then(done, () => {
        host.error('Couldn’t read that image.')
        done(null)
      })
    // in the page: Safari may forget one that isn't while the pictures are open
    document.body.append(input)
    input.click()
  })
