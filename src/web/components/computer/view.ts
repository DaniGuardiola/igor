/** Instead of the live view where igor has no address to show it from (ComputerStatus.viewUrl is null). */
export const NO_VIEW =
  'The computer is running, but its screen can’t be shown here. Away from where igor runs, the screen needs an address of its own: add it in Settings, under Web access. Where igor runs, another program may be using its port: igor’s log says so.'

/**
 * The frame it is in. The page in it comes from the computer, so it is up to the assistants: it can't go anywhere but
 * in its frame, nor open windows.
 */
export const VIEW_FRAME = {
  allow: 'clipboard-read; clipboard-write; fullscreen; autoplay',
  sandbox: 'allow-scripts allow-same-origin allow-forms allow-modals allow-pointer-lock allow-downloads',
}
