# The window the downloaded DMG opens to, laid out by dmgbuild (see dmg.sh):
# the app alone in the middle, over background.png (drawn from
# background.html by scripts/brand.py build-dmg, with the glow pulsing behind
# the app). Double-clicked here, Closedhand adds itself to Applications
# (Installer.swift), so there is no Applications shortcut to drag to. Finder
# writes the icon label in black over a picture, so the background stays light.
import os
app = defines['app']
files = [app]
background = defines['background']
format = 'UDZO'
# 432 points tall: Finder's title bar takes 32 of them, leaving the
# background's 400.
window_rect = ((200, 120), (640, 432))
icon_size = 128
text_size = 13
icon_locations = {os.path.basename(app): (320, 222)}
# Finder shows "Closedhand", not "Closedhand.app", here and in Applications
# (the flag goes with the copy).
hide_extensions = [os.path.basename(app)]
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
