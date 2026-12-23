import { nativeTheme, type IpcMainInvokeEvent } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AgentAwakeService } from '../../power/agent-awake-service'
import { sanitizeRendererSettingsUpdate } from './renderer-settings-update'
import { sanitizeFloatingWorkspaceDirectorySetting } from '../worktrees/floating-workspace-directory'
import { sanitizeNetworkSettings } from './network-settings-sanitization'
import { normalizeAppIconId } from '../../../shared/app-lifecycle/identity/app-icon'
import { normalizeUiLanguage } from '../../../shared/i18n/ui-language'
import { normalizeTerminalCustomThemes } from '../../../shared/terminal-themes/terminal-custom-themes'
import { normalizeDesktopTerminalScrollbackRows } from '../../../shared/terminal/replay/terminal-scrollback-policy'
import { normalizeTerminalLineHeight } from '../../../shared/terminal/appearance/terminal-line-height-settings'
import {
  normalizeMobilePairingCustomAddress,
  normalizeMobilePairingCustomAddresses
} from '../../../shared/remote-runtime/pairing/mobile-pairing-custom-address'
import {
  computerAwakeSettingsForMode,
  normalizeComputerAwakeMode
} from '../../../shared/app-lifecycle/computer-awake-mode'
import {
  automaticUpdateSettingsForMode,
  normalizeAutomaticUpdateMode
} from '../../../shared/updater/automatic-update-mode'
import { resolveAiVaultSearchSettings } from '../../../shared/ai-vault/search/ai-vault-search-settings'
import { normalizeGiteaApiBaseUrlSetting } from '../../../shared/source-control/gitea-settings'
import { applySettingsUpdateSideEffects } from './settings-update-side-effects'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  CLAUDE_WORKSPACE_SYSTEM_ACCOUNT,
  claudeWorkspaceIdentity
} from '../../claude-accounts/selection/claude-workspace-account'

export async function handleSettingsSet(
  store: Store,
  agentAwakeService: AgentAwakeService | undefined,
  event: IpcMainInvokeEvent,
  args: Partial<GlobalSettings>
): Promise<{
  sanitizedArgs: Partial<GlobalSettings>
  before: GlobalSettings
  result: GlobalSettings
}> {
  const sanitizedArgs = sanitizeRendererSettingsUpdate(args)
  const routing = sanitizedArgs.claudeWorkspaceAccountRouting
  if (routing != null) {
    const accounts = store.getSettings().claudeManagedAccounts
    const isLocalAccount = (id: string): boolean =>
      id === CLAUDE_WORKSPACE_SYSTEM_ACCOUNT ||
      accounts.some((account) => account.id === id && account.managedAuthRuntime !== 'wsl')
    if (
      typeof routing.root !== 'string' ||
      !isAbsolute(routing.root) ||
      routing.workAccountId === routing.personalAccountId ||
      !isLocalAccount(routing.workAccountId) ||
      !isLocalAccount(routing.personalAccountId)
    ) {
      throw new Error(
        'Choose an absolute folder path and two distinct Claude accounts on this computer.'
      )
    }
    const root = await realpath(routing.root).catch(() => null)
    if (!root || !(await stat(root).catch(() => null))?.isDirectory()) {
      throw new Error('The Claude project root folder could not be opened.')
    }
    const router = getClaudeProfileRouter()
    if (!router) {
      throw new Error('Claude account management is unavailable on this host.')
    }
    const work = router.workspaceAccountEnrollment(routing.workAccountId)
    const personal = router.workspaceAccountEnrollment(routing.personalAccountId)
    const workIdentity = work.recipe.workspaceIdentity
    const personalIdentity = personal.recipe.workspaceIdentity
    if (workIdentity === personalIdentity) {
      throw new Error('Choose two different Claude subscriptions.')
    }
    const workStartup = claudeWorkspaceIdentity(work.login.email, work.login.organizationName)
    const personalStartup = claudeWorkspaceIdentity(
      personal.login.email,
      personal.login.organizationName
    )
    if (!workStartup || !personalStartup || workStartup === personalStartup) {
      throw new Error(
        'Claude must report a distinct account and organization for each project assignment.'
      )
    }
    sanitizedArgs.claudeWorkspaceAccountRouting = {
      root,
      workAccountId: routing.workAccountId,
      personalAccountId: routing.personalAccountId,
      workIdentity,
      personalIdentity
    }
  }
  // Generic settings writers cannot change the server preference owned by Advanced controls.
  delete sanitizedArgs.activeRuntimeEnvironmentId
  // Only the main-process directory picker may grant trusted floating-workspace paths.
  delete sanitizedArgs.floatingTerminalTrustedCwds
  // Only the main-process UNC confirmation dialog may persist trusted UNC hosts.
  delete sanitizedArgs.allowedUncHosts
  // Cooldowns, handled cut identities and floors are written only by the host's account operations.
  delete sanitizedArgs.accountCooldowns
  delete sanitizedArgs.automaticAccountSwitchHandledCuts
  delete sanitizedArgs.automaticAccountSwitchFloors
  delete sanitizedArgs.automaticAccountSwitchHistory
  if ('automaticUpdateMode' in sanitizedArgs) {
    Object.assign(
      sanitizedArgs,
      automaticUpdateSettingsForMode(
        normalizeAutomaticUpdateMode(
          sanitizedArgs.automaticUpdateMode,
          sanitizedArgs.automaticUpdates
        )
      )
    )
  } else if ('automaticUpdates' in sanitizedArgs) {
    Object.assign(
      sanitizedArgs,
      automaticUpdateSettingsForMode(sanitizedArgs.automaticUpdates ? 'auto' : 'notify')
    )
  }
  if ('computerAwakeMode' in sanitizedArgs) {
    Object.assign(
      sanitizedArgs,
      computerAwakeSettingsForMode(
        normalizeComputerAwakeMode(
          sanitizedArgs.computerAwakeMode,
          sanitizedArgs.keepComputerAwakeWhileAgentsRun
        )
      )
    )
  } else if ('keepComputerAwakeWhileAgentsRun' in sanitizedArgs) {
    Object.assign(
      sanitizedArgs,
      computerAwakeSettingsForMode(sanitizedArgs.keepComputerAwakeWhileAgentsRun ? 'auto' : 'off')
    )
  }
  if (typeof args.floatingTerminalCwd === 'string') {
    sanitizedArgs.floatingTerminalCwd = await sanitizeFloatingWorkspaceDirectorySetting(
      store,
      args.floatingTerminalCwd
    )
  }
  sanitizeNetworkSettings(args, sanitizedArgs)
  if ('appIcon' in args) {
    sanitizedArgs.appIcon = normalizeAppIconId(args.appIcon)
  }
  if ('aiVaultSearch' in args) {
    sanitizedArgs.aiVaultSearch = resolveAiVaultSearchSettings(args)
  }
  if ('terminalCustomThemes' in args) {
    sanitizedArgs.terminalCustomThemes = normalizeTerminalCustomThemes(args.terminalCustomThemes)
  }
  if ('terminalScrollbackRows' in args) {
    sanitizedArgs.terminalScrollbackRows = normalizeDesktopTerminalScrollbackRows(
      args.terminalScrollbackRows
    )
  }
  if ('terminalLineHeight' in args) {
    sanitizedArgs.terminalLineHeight = normalizeTerminalLineHeight(args.terminalLineHeight)
  }
  if ('uiLanguage' in args) {
    sanitizedArgs.uiLanguage = normalizeUiLanguage(args.uiLanguage)
  }
  if ('giteaApiBaseUrl' in args) {
    sanitizedArgs.giteaApiBaseUrl = normalizeGiteaApiBaseUrlSetting(args.giteaApiBaseUrl)
  }
  if ('mobilePairingCustomAddress' in args) {
    sanitizedArgs.mobilePairingCustomAddress = normalizeMobilePairingCustomAddress(
      args.mobilePairingCustomAddress
    )
  }
  if ('mobilePairingCustomAddresses' in args) {
    sanitizedArgs.mobilePairingCustomAddresses = normalizeMobilePairingCustomAddresses(
      args.mobilePairingCustomAddresses
    )
  }
  if (args.theme) {
    nativeTheme.themeSource = args.theme
  }
  if (sanitizedArgs.browserPasswordsFillRequiresReauth === false) {
    const { confirmBrowserPasswordOwner } =
      await import('../../browser-passwords/browser-password-reauth')
    if (
      store.getSettings().browserPasswordsFillRequiresReauth !== true ||
      !(await confirmBrowserPasswordOwner('turn off saved password fill authentication', {
        always: true
      }))
    ) {
      delete sanitizedArgs.browserPasswordsFillRequiresReauth
    }
  }
  // No-op UI saves must not inflate settings_changed adoption telemetry.
  const before = store.getSettings()
  const updateOptions = {
    notifyListeners: true,
    originWebContentsId: event.sender.id
  }
  const result =
    'alwaysForceDeleteWorktrees' in sanitizedArgs ||
    'alwaysForceDeletePreservedBranches' in sanitizedArgs
      ? await store.updateSettingsAndFlush(sanitizedArgs, updateOptions)
      : store.updateSettings(sanitizedArgs, updateOptions)
  // Enter side effects synchronously after persisting so proxy request barriers activate before yielding.
  await applySettingsUpdateSideEffects({
    store,
    agentAwakeService,
    sanitizedArgs,
    before,
    result
  })
  return { sanitizedArgs, before, result }
}
