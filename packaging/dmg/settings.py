# How the disk image looks when opened. Read by dmgbuild (scripts/app/make-dmg.sh).
import os.path

app = defines["app"]  # noqa: F821 (dmgbuild provides it)

format = "ULMO"  # LZMA: a quarter smaller than the others, and every update downloads all of it
filesystem = "APFS"
files = [app]
symlinks = {"Applications": "/Applications"}
icon = os.path.join(app, "Contents/Resources/AppIcon.icns")  # the volume's own icon
if not os.path.exists(icon):
    icon = None

# background.png is drawn from background.svg; with background@2x.png beside it, dmgbuild makes the
# one file that is sharp on every screen. After changing the SVG, in this folder:
#   sips -s format png background.svg --out background.png
#   sips -s format png -z 800 1280 background.svg --out background@2x.png
background = "packaging/dmg/background.png"
window_rect = ((200, 160), (640, 400))
icon_locations = {"igor.app": (170, 190), "Applications": (470, 190)}
icon_size = 128
text_size = 13
default_view = "icon-view"
show_status_bar = show_tab_view = show_toolbar = show_pathbar = show_sidebar = False
