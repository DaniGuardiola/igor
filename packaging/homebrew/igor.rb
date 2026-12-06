cask "igor" do
  version "0.0.0"
  sha256 "0000000000000000000000000000000000000000000000000000000000000000"

  url "https://github.com/DaniGuardiola/igor/releases/download/v#{version}/igor-#{version}-arm64.dmg"
  name "igor"
  desc "Personal assistants with a computer of their own"
  homepage "https://github.com/DaniGuardiola/igor"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on arch: :arm64
  depends_on macos: :ventura

  app "igor.app"
  binary "#{appdir}/igor.app/Contents/Resources/igor/bin/igor"

  # igor runs in the background, without the app. Its server sees by itself that the app was replaced (it starts
  # again from the new one) or removed (it stops, and turns the assistants' computer off), so an upgrade doesn't
  # stop it under their hands. Only what starts it at login is left when it wasn't running.
  uninstall quit:  "boo.igor.app",
            trash: "~/Library/LaunchAgents/boo.igor.server.plist"

  # ~/.igor is everything: conversations, memory, settings and the assistants' computer.
  zap trash: [
    "~/.igor",
    "~/Library/Caches/boo.igor.app",
    "~/Library/HTTPStorages/boo.igor.app",
    "~/Library/HTTPStorages/boo.igor.app.binarycookies",
    "~/Library/Preferences/boo.igor.app.plist",
    "~/Library/Saved Application State/boo.igor.app.savedState",
    "~/Library/WebKit/boo.igor.app",
  ]
end
