#!/bin/bash
# igor-python (/opt/igor/py: a uv venv on Debian's Python with the data/document libraries) and the
# baked uv tools (/opt/igor/tools, binaries in /usr/local/bin).
. /tmp/igor/lib.sh
export UV_CACHE_DIR=/tmp/igor/uv-cache UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy UV_COMPILE_BYTECODE=1
unset VIRTUAL_ENV

uv venv --python /usr/bin/python3 /opt/igor/py
mapfile -t libs < <(pkglist /tmp/igor/python.txt)
uv pip install --python /opt/igor/py/bin/python "${libs[@]}"
/opt/igor/py/bin/python -c 'import numpy, pandas, matplotlib, openpyxl, xlsxwriter, docx, pptx, pypdf, pdfplumber, reportlab, PIL, lxml, bs4, httpx, requests, yaml, tabulate, duckdb, markitdown'

export UV_TOOL_DIR=/opt/igor/tools UV_TOOL_BIN_DIR=/usr/local/bin
while read -r tool; do
  uv tool install --python /usr/bin/python3 "$tool"
done < <(pkglist /tmp/igor/uv.txt)
want . ocrmypdf --version
want . yt-dlp --version

rm -rf /tmp/igor /root/.cache
