// What igor adds to the live view's page (proxy.ts puts it in the HTML). The streaming client's own side
// drawer is off (docker.ts), and with it went the only ways to type and paste on a phone: two small
// buttons bring those back, on touch screens only. They talk to the client with its own page messages. And the picture can
// be zoomed there (view-zoom.ts).
import { closeUp, settle, zoomAt, zoomByTouch } from './view-zoom'

const icon = (paths: string) =>
  `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`

const KEYBOARD = icon('<rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M8 12h.01M12 12h.01M16 12h.01M7 16h10"/>')
const PASTE = icon('<rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>')

const EXTRAS = `<style>
#igor-touch{display:none;position:fixed;z-index:2147483000;right:12px;bottom:max(12px,env(safe-area-inset-bottom));gap:8px}
@media (pointer:coarse){#igor-touch{display:flex}html{touch-action:none}}
#igor-touch button{display:grid;place-items:center;width:44px;height:44px;padding:0;border:1px solid rgb(255 255 255/.14);border-radius:50%;background:rgb(38 37 35/.88);color:#fff;touch-action:manipulation}
#igor-touch button:active{transform:scale(.95)}
</style>
<div id="igor-touch"><button type="button" id="igor-paste" aria-label="Paste">${PASTE}</button><button type="button" id="igor-keyboard" aria-label="Keyboard">${KEYBOARD}</button></div>
<script>(function () {
  var box = document.getElementById('igor-touch')
  // the client listens for touches on the whole page: these are not for the computer
  ;['touchstart', 'touchend', 'pointerdown', 'pointerup', 'mousedown', 'mouseup'].forEach(function (t) {
    box.addEventListener(t, function (e) { e.stopPropagation() }, { passive: true })
  })
  // from outside: can a script in this page read the sign-in? Then igor says so in its settings (web-access.ts)
  if (location.protocol === 'https:') fetch('/sign-in', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ readable: /(^|; )CF_Authorization=/.test(document.cookie) }) }).catch(function () {})
  var send = function (m) { window.postMessage(m, location.origin) }
  document.getElementById('igor-keyboard').addEventListener('click', function () {
    // iOS only opens the keyboard for a focus inside the tap
    var input = document.getElementById('keyboard-input-assist')
    if (input) input.focus({ preventScroll: true })
    send({ type: 'showVirtualKeyboard' })
  })
  var key = function (type, code, k, ctrl) {
    window.dispatchEvent(new KeyboardEvent(type, { code: code, key: k, ctrlKey: ctrl, bubbles: true, cancelable: true }))
  }
  document.getElementById('igor-paste').addEventListener('click', function () {
    if (!navigator.clipboard || !navigator.clipboard.readText) return
    navigator.clipboard.readText().then(function (text) {
      if (!text) return
      send({ type: 'clipboardUpdateFromUI', text: text })
      // once it's on the computer's clipboard: Ctrl+V there
      setTimeout(function () {
        key('keydown', 'ControlLeft', 'Control', true)
        key('keydown', 'KeyV', 'v', true)
        key('keyup', 'KeyV', 'v', true)
        key('keyup', 'ControlLeft', 'Control', false)
      }, 300)
    }, function () {})
  })
})()
${[settle, zoomAt, closeUp].join('\n')}
;(${zoomByTouch})()</script>`

/** the client's page with igor's touch buttons in it */
export function withViewExtras(html: string): string {
  const at = html.lastIndexOf('</body>')
  return at < 0 ? html : html.slice(0, at) + EXTRAS + html.slice(at)
}
