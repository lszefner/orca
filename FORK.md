# Orca fork features

Keep these behaviors across stable releases. Compare the installed tree and any pending local changes with the release before rebasing.

## Claude accounts

Settings → AI Provider Accounts → Claude → **Separate Claude accounts by project** defaults to on. On a configured Mac, new local chats and workers use their project's subscription. Each must reject the other identity. Existing project-bound sessions, resumes and queued retries keep their original account.

Turning separation off makes new chats and workers follow Orca's selected Claude account across projects. Turning it back on restores project routing. The switch leaves saved logins and project mappings untouched. If an earlier chat has no verified project binding, start a new chat instead of silently assigning one.

Bot settings → Agent → **Claude account** is per bot: follow project folders (default) or always use work. Bot homes sit outside the work root, so an unset bot uses personal. Always work covers every new chat in that bot's home, including automation runs, group seats and teammates' chats, while separation is on. Chats already bound keep their account, so start a new chat after changing it. Workers in other projects still route by their project. If the work mapping is missing or unusable, or Orca can't read the bot's saved record, the chat must fail, never use the other account. The choice is `claudeAccount` on the bot record, never in `claude-project-accounts.json`. Only the owner's Orca window or phone can change it, never the CLI, a plugin, the bot or a teammate. Moving the bot to another computer keeps the choice, so without a work mapping there its chats fail. It never appears in a team's audit log.

Test both toggle directions with disposable profiles, including selection of the opposite account in each project. Keep the separate real subscription checks before installation. Never commit account mappings, credentials or profile data.

## Project panes

Keep multiple projects open side by side, including sidebar drops, split placement, independent focus, switching and layout restoration. Preserve workspace ownership across hosts. Check that hiding or removing a project cannot expose a different owner's pane.

In split-pane search, show matching workspaces above files. When both match and no agent or action matches, Enter opens the workspace even after files load. Keep file-only search, arrow selection and the empty picker intact. Run the maintenance workspace-search scenario before installing.

## Dia browser import

Keep existing Dia profile detection and cookie import when compatible. This is optional if upstream changes make it impractical. Prioritize project panes and Claude routing.
