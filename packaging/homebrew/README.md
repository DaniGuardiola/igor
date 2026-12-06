# Homebrew

`igor.rb` is the cask for [DaniGuardiola/homebrew-tap](https://github.com/DaniGuardiola/homebrew-tap).
Add it there once, after igor's first release. From then on the tap's hourly workflow moves it to each new
release by itself.

In a clone of the tap, next to this one:

1. Copy the cask:

   ```sh
   cp ../igor/packaging/homebrew/igor.rb Casks/igor.rb
   ```

2. Add this line to `CASKS` in `scripts/bump.py`:

   ```python
       'igor': ('DaniGuardiola/igor', 'igor-{version}-arm64.dmg'),
   ```

3. Fill in the version and checksum (the `0.0.0` in the file is a placeholder), try it, and push:

   ```sh
   python3 scripts/bump.py
   git add Casks scripts
   git commit -m "Add igor"
   git push
   brew install --cask daniguardiola/tap/igor
   ```

Not before the first release: `bump.py` stops when a project has none, and then no cask is updated.
