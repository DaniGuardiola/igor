#!/bin/bash
# Debian packages from packages/apt.txt, locales, and the short names Debian renames (fd, bat).
. /tmp/igor/lib.sh
apt-get update
mapfile -t pkgs < <(pkglist /tmp/igor/apt.txt)
apt-get install -y --no-install-recommends "${pkgs[@]}"

# en_US and es_ES UTF-8 locales
sed -i -E 's/^# *((en_US|es_ES)\.UTF-8 UTF-8)/\1/' /etc/locale.gen
locale-gen

ln -sf /usr/bin/fdfind /usr/local/bin/fd
ln -sf /usr/bin/batcat /usr/local/bin/bat

# a broken install fails the build here
want ripgrep rg --version
want fd fd --version
want bat bat --version
want tmux tmux -V
want ffmpeg ffmpeg -version
want LibreOffice soffice --version
want tesseract tesseract --version
want qpdf qpdf --version
want . gs --version
want mutool mutool -v
want ImageMagick convert -version
want . exiftool -ver
want dot dot -V
want . sqlite3 --version
want git-lfs git lfs version
want mlr mlr --version
want . http --version
want ShellCheck shellcheck --version
want gcc gcc --version
want Python python3 --version
want . zbarimg --version
want es_ES locale -a

apt-get clean
rm -rf /var/lib/apt/lists/* /tmp/igor /var/log/apt/* /var/cache/debconf/*-old /root/.config /root/.cache
